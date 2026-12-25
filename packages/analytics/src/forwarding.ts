/**
 * Vendor forwarding: the write-only provider contract that lets a host send normalized hits to an
 * external analytics vendor (Plausible / PostHog / GA4-style) next to its built-in sink.
 *
 * Two roles, deliberately not one: the host's built-in sink stays the PRIMARY `AnalyticsSinkPort`
 * (it is the only thing dashboards and recent-hits read), and vendors are FORWARDERS. A vendor can
 * therefore never become the primary, so switching or removing one never loses or hides local data.
 */
import type { Clock, HttpClientPort } from "@jini-ai/core/primitives";
import {
  createProviderRegistry, type ProviderContext, type ProviderDefinition, type ProviderRegistry, type ProviderResult, type RegisteredProvider,
} from "@jini-ai/core/provider-registry";
import { redactPiiPathSegments } from "./ingest.js";
import type { AnalyticsHooks, AnalyticsSinkPort } from "./ports.js";
import type { NormalizedHit } from "./types.js";

/** Registry contract name; plugin contributions must declare the same string. */
export const ANALYTICS_FORWARDER_CONTRACT = "analytics.forwarder";

/** Registry contract name for plugin-contributed `beforeIngest` handlers. */
export const ANALYTICS_INGEST_HOOK_CONTRACT = "analytics.ingest_hook";

/** Setting value meaning "built-in sink only, forward nowhere" (the default). */
export const LOCAL_ANALYTICS_SINK_ID = "local";

/**
 * The subset of a hit a vendor receives (data minimisation). Raw IP/UA never exist past ingest, so
 * they cannot appear here; `region` and `sessionId` are dropped too. `visitorHash` stays (daily
 * rotating, per-site salted, not reversible) so a vendor can count uniques.
 */
export type ForwardedHit = Pick<
  NormalizedHit,
  | "workspaceId" | "occurredAt" | "kind" | "path" | "referrerHost" | "utm" | "country"
  | "deviceClass" | "browserFamily" | "osFamily" | "visitorHash" | "eventName" | "eventProps"
>;

/** One vendor bound to its credential. Returns a result instead of throwing (shared provider policy). */
export interface AnalyticsForwarder {
  forward(required: { hit: ForwardedHit; context: ProviderContext }): Promise<ProviderResult<void>>;
}

/** A credential the host resolved from its own store; `null` for vendors that need none. */
export interface AnalyticsForwarderCredential {
  readonly token: string;
  readonly baseUrl: string;
  readonly username?: string;
}

/** What a vendor module exports (same shape as host mail adapter modules). */
export interface AnalyticsForwarderModule {
  /** Host credential-store label the vendor key is saved under; absent for vendors that need none. */
  readonly credentialLabel?: string;
  create(required: { credential: AnalyticsForwarderCredential | null; kit: { httpClient: HttpClientPort } }): AnalyticsForwarder;
}

/**
 * Copies only the forwarded fields into a fresh, deep-copied object, so a vendor that mutates its
 * input can never reach the primary's record or another vendor's hit. Email-shaped path segments
 * are redacted: the hit is leaving the host. @complexity O(size of the hit).
 */
export function toForwardedHit(required: { hit: NormalizedHit }, _optional: Record<string, never> = {}): ForwardedHit {
  const { hit } = required;
  return {
    workspaceId: hit.workspaceId, occurredAt: hit.occurredAt, kind: hit.kind, path: redactPiiPathSegments({ path: hit.path }),
    referrerHost: hit.referrerHost, utm: { ...hit.utm }, country: hit.country, deviceClass: hit.deviceClass,
    browserFamily: hit.browserFamily, osFamily: hit.osFamily, visitorHash: hit.visitorHash,
    eventName: hit.eventName, eventProps: hit.eventProps === null ? null : structuredClone(hit.eventProps),
  };
}

/** @returns Why `exported` is not a forwarder module, or the module itself. @complexity O(1). */
export function asAnalyticsForwarderModule(required: { exported: unknown }, _optional: Record<string, never> = {}): AnalyticsForwarderModule | string {
  const candidate = required.exported as { create?: unknown } | null;
  if (typeof candidate !== "object" || candidate === null || typeof candidate.create !== "function") {
    return "its module has no create() function";
  }
  const label = (candidate as { credentialLabel?: unknown }).credentialLabel;
  if (label !== undefined && (typeof label !== "string" || label.trim() === "")) return "its credentialLabel must be a non-empty string";
  return candidate as AnalyticsForwarderModule;
}

/** @returns Why `exported` is not a `beforeIngest` hook, or the hook itself. @complexity O(1). */
export function asAnalyticsIngestHook(required: { exported: unknown }, _optional: Record<string, never> = {}): AnalyticsHooks | string {
  const candidate = required.exported as { beforeIngest?: unknown } | null;
  if (typeof candidate !== "object" || candidate === null || typeof candidate.beforeIngest !== "function") {
    return "its module has no beforeIngest() function";
  }
  return candidate as AnalyticsHooks;
}

/**
 * The keyed forwarder registry. `"local"` is reserved: it names the built-in-only choice.
 * @complexity As `createProviderRegistry`.
 */
export function createAnalyticsForwarderRegistry(
  _required: Record<string, never> = {},
  optional: { seed?: readonly ProviderDefinition<AnalyticsForwarderModule>[] } = {},
): ProviderRegistry<AnalyticsForwarderModule> {
  return createProviderRegistry<AnalyticsForwarderModule>({ contract: ANALYTICS_FORWARDER_CONTRACT }, {
    validate: ({ provider }) => {
      const reason = asAnalyticsForwarderModule({ exported: provider });
      return typeof reason === "string" ? reason : undefined;
    },
    ...(optional.seed ? { seed: optional.seed } : {}),
  });
}

/** One forwarder bound for a request, plus the id used in log-safe reports. */
export interface BoundAnalyticsForwarder {
  readonly id: string;
  readonly forwarder: AnalyticsForwarder;
  readonly context: ProviderContext;
}

/** Log-safe failure report: never carries the hit or a vendor payload. */
export type AnalyticsForwardReport = (required: { forwarderId: string; outcome: "rejected" | "unknown" | "threw" | "dropped"; message: string }) => void;

/** Caps vendor calls in flight across every fan-out sink that shares it. */
export interface AnalyticsForwardLimiter {
  tryAcquire(_required?: Record<string, never>): boolean;
  release(_required?: Record<string, never>): void;
}

/** Default cap: enough for normal traffic; a beacon flood sheds vendor calls, never local hits. */
export const DEFAULT_MAX_FORWARDS_IN_FLIGHT = 64;

/**
 * One shared in-flight cap. A host builds it once (per process) because fan-out sinks may be
 * built per request; over the cap a forward is dropped and reported, so a flood of beacons can
 * neither pile up unbounded vendor calls nor be amplified at a vendor.
 * @complexity O(1) per call.
 */
export function createAnalyticsForwardLimiter(
  _required: Record<string, never> = {},
  optional: { maxInFlight?: number } = {},
): AnalyticsForwardLimiter {
  const { maxInFlight = DEFAULT_MAX_FORWARDS_IN_FLIGHT } = optional;
  let inFlight = 0;
  return {
    tryAcquire: () => {
      if (inFlight >= maxInFlight) return false;
      inFlight += 1;
      return true;
    },
    release: () => { inFlight = Math.max(0, inFlight - 1); },
  };
}

/**
 * Runs one forward; every failure becomes a report, never a throw. Reports carry fixed codes only:
 * a vendor's thrown text or result message may echo its credential or the hit, so it is discarded.
 * @complexity O(1) + vendor call.
 */
async function forwardOne(required: { bound: BoundAnalyticsForwarder; hit: ForwardedHit; report: AnalyticsForwardReport }): Promise<void> {
  const { bound, hit, report } = required;
  try {
    const result = await bound.forwarder.forward({ hit, context: bound.context });
    if (result.status !== "ok") report({ forwarderId: bound.id, outcome: result.status, message: result.error.code });
  } catch {
    report({ forwarderId: bound.id, outcome: "threw", message: "forwarder threw" });
  }
}

/** Default: detach. The beacon response must never wait on a vendor. */
const detach = (_task: Promise<void>): void => undefined;

/**
 * Composite sink: the primary is awaited (its failures propagate exactly as before); each forwarder
 * then receives the minimised hit without being awaited. Reads and capabilities are the primary's.
 * With no forwarders this is behaviourally the primary itself.
 * @param optional.schedule - Receives each in-flight forward; tests await it, production detaches.
 * @param optional.limiter - Shared in-flight cap; over it a forward is dropped and reported.
 * @complexity accept O(f) forwarders scheduled; acceptBatch O(n·f).
 */
export function createFanOutAnalyticsSink(
  required: { primary: AnalyticsSinkPort },
  optional: {
    forwarders?: readonly BoundAnalyticsForwarder[];
    report?: AnalyticsForwardReport;
    schedule?: (task: Promise<void>) => void;
    limiter?: AnalyticsForwardLimiter;
  } = {},
): AnalyticsSinkPort {
  const { primary } = required;
  const { forwarders = [], schedule = detach, limiter } = optional;
  const report: AnalyticsForwardReport = (failure) => {
    try {
      void Promise.resolve(optional.report?.(failure)).catch(() => undefined);
    } catch {
      // A failing reporter must not interrupt an ingest or reject a detached forward.
    }
  };
  const send = (bound: BoundAnalyticsForwarder, hit: ForwardedHit): void => {
    if (!limiter) return schedule(forwardOne({ bound, hit, report }));
    if (!limiter.tryAcquire()) return report({ forwarderId: bound.id, outcome: "dropped", message: "too many vendor calls in flight" });
    schedule(forwardOne({ bound, hit, report }).finally(() => limiter.release()));
  };
  // One projection per vendor (not one shared object): see toForwardedHit.
  const fanOut = (hit: NormalizedHit): void => {
    for (const bound of forwarders) send(bound, toForwardedHit({ hit }));
  };
  return {
    capabilities: (input) => primary.capabilities(input),
    list: (input, listOptional) => primary.list(input, listOptional),
    accept: async ({ hit }) => {
      await primary.accept({ hit });
      fanOut(hit);
    },
    acceptBatch: async ({ hits }) => {
      await primary.acceptBatch({ hits });
      for (const hit of hits) fanOut(hit);
    },
  };
}

/** Report for a `beforeIngest` handler that threw; the hit passed through it unchanged. */
export type AnalyticsHookReport = (required: { index: number; message: string }) => void;

/**
 * Chains `beforeIngest` handlers in order. `null` from any handler drops the hit and stops the
 * chain. A handler that throws is skipped (the hit passes unchanged) and reported: one broken
 * plugin must not silently zero a site's analytics.
 * @returns `undefined` when there are no handlers, so callers keep the hook-free path.
 * @complexity O(h) handlers per hit.
 */
export function composeBeforeIngestHooks(
  required: { hooks: readonly AnalyticsHooks[] },
  optional: { report?: AnalyticsHookReport } = {},
): AnalyticsHooks | undefined {
  const { hooks } = required;
  if (hooks.length === 0) return undefined;
  const report = optional.report ?? (() => undefined);
  return {
    beforeIngest: async ({ hit }) => {
      let current: NormalizedHit = hit;
      for (const [index, hook] of hooks.entries()) {
        try {
          const next = await hook.beforeIngest({ hit: current });
          if (next === null) return null;
          current = next;
        } catch {
          // Fixed text: a plugin's exception may carry the hit or a secret into host logs.
          report({ index, message: "beforeIngest handler threw" });
        }
      }
      return current;
    },
  };
}

/** Plugin providers are re-read at most this often: a beacon is high-volume, a plugin change is not. */
export const DEFAULT_ANALYTICS_PROVIDERS_TTL_MS = 60_000;

/**
 * Memoises an async provider load for `ttlMs`, so a per-beacon read costs one plugin load per TTL
 * window. A failed load is not cached (the next caller retries), and a late rejection of an older
 * load never evicts a newer entry. `onLoad` runs once per successful load (hosts report refusals).
 * @complexity O(1) per call; one load per TTL window.
 */
export function cacheAnalyticsProviderLoad<T>(
  required: { load: () => Promise<T>; clock: Pick<Clock, "nowMs"> },
  optional: { ttlMs?: number; onLoad?: (value: T) => void } = {},
): () => Promise<T> {
  const { load, clock } = required;
  const { ttlMs = DEFAULT_ANALYTICS_PROVIDERS_TTL_MS, onLoad } = optional;
  let cached: { at: number; value: Promise<T> } | undefined;
  return () => {
    const now = clock.nowMs();
    if (cached && now - cached.at < ttlMs) return cached.value;
    const value = load().then((loaded) => { onLoad?.(loaded); return loaded; });
    cached = { at: now, value };
    value.catch(() => { if (cached?.value === value) cached = undefined; });
    return value;
  };
}

/**
 * Resolves the per-site `sink` setting to a registered forwarder. `"local"` (or empty) means the
 * built-in sink only. An unknown id fails toward NOT sending data and says why.
 * @complexity O(1).
 */
export function selectAnalyticsForwarder(
  required: { registry: ProviderRegistry<AnalyticsForwarderModule>; sinkId: string },
  _optional: Record<string, never> = {},
): { entry?: RegisteredProvider<AnalyticsForwarderModule>; warning?: string } {
  const { registry, sinkId } = required;
  if (sinkId === "" || sinkId === LOCAL_ANALYTICS_SINK_ID) return {};
  const entry = registry.get({ id: sinkId });
  if (entry) return { entry };
  return { warning: `analytics sink '${sinkId}' is not installed; hits stay in the built-in sink only` };
}

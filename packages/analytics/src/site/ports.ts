/**
 * @file Port contracts and dependency seams for the host's `analytics` library.
 *
 * Purpose:
 * Declares the dependency-inversion seams the analytics design introduces. INTERFACES ONLY —
 * no adapters, no feature logic. The old `repo.memory.ts` fork is deleted: Jini owns the buffer (DELETED-CODE.md). Adapters use
 * `jini-adapters.ts` / the storage-layer analytics sink and a
 * `sink.local.ts` / `sink.forwarding.ts` split (built later), following the feature-module
 * pattern used by `src/features/*`.
 *
 * Port decisions (ADR-006 rule-of-two — a port needs two plausible adapters, one built now):
 * - `AnalyticsSinkPort` (WRITE seam): the ingest beacon hands each normalized, PII-free hit to
 *   this port. Adapters: `@jini-ai/analytics` LocalBufferSink (process-local) and the durable
 *   `SqliteBufferSink`. This is the seam that makes "bring your own external analytics" (the
 *   Tier-3 replaceability the §3.5 placement rule wants) real without a repaint — the honest
 *   analogue of ADR-027's `BlobStorePort` (local now, S3 named-next). The once named-next
 *   `ForwardingSink` landed (2026-10-21) as `@jini-ai/analytics` vendor FORWARDERS behind a
 *   fan-out sink, not as a replacement sink: the built-in sink always stays the primary, and the
 *   per-site `core.analytics.sink` setting adds one plugin-contributed vendor next to it
 *   (`forwarding.ts`, `.cloud-coord/analytics-DESIGN.md`).
 */
import type { Clock as ClockPort, IdGenerator as IdGeneratorPort, UUID } from "@jini-ai/core/primitives";
import type { AnalyticsSiteConfig, NormalizedHit } from "../index.js";

/** Static capabilities of a sink adapter (frozen-minimal surface, cf. ADR-027 presign). */
export interface AnalyticsSinkCapabilities {
  /** Whether the sink persists locally (queryable dashboards) or only forwards outbound. */
  readonly durable: boolean;
  /** Whether the sink can accept batches in one call. */
  readonly batch: boolean;
}

/**
 * WRITE seam (ADR-006). Only the PII-free `NormalizedHit` crosses this boundary — the ingest
 * seam has already stripped PII, resolved the workspace, and computed the cookie-less
 * `visitorHash`. `accept` is fire-and-forget and MUST NOT block the beacon response.
 */
export interface AnalyticsSinkPort {
  capabilities(): AnalyticsSinkCapabilities;
  accept(required: { hit: NormalizedHit }, optional?: Record<string, never>): Promise<void>;
  acceptBatch(required: { hits: readonly NormalizedHit[] }, optional?: Record<string, never>): Promise<void>;
  /**
   * Newest-first recent hits (the admin "recent hits" screen's only read). Async: the durable
   * adapter reads through the storage kernel, which is async on every dialect.
   */
  list(required: Record<string, never>, optional?: { limit?: number }): Promise<NormalizedHit[]>;
}

/** Reads the per-site analytics config (backed by ADR-028 settings; a value, not a heavy port). */
export interface AnalyticsConfigPort {
  get(input: { workspaceId: UUID }): Promise<AnalyticsSiteConfig>;
}

/**
 * Extension hooks (ADR-009 lane 3). Async + serializable-only to stay inside the frozen ABI
 * (ADR-024 §3): a plugin hook may run out-of-process. `beforeIngest` may annotate or DROP a hit
 * (return `null`) — e.g. exclude internal traffic; it can never see PII because it only ever
 * receives an already-normalized hit.
 * Wired 2026-10-21: plugin analytics-hooks contributions (the host's `*-analytics-hooks.json`) are chained by
 * `forwarding.ts#createPluginAnalyticsHooks` and reach the beacon route.
 */
export interface AnalyticsHooks {
  beforeIngest(required: { hit: NormalizedHit }, optional?: Record<string, never>): Promise<NormalizedHit | null>;
}

// ---- Application dependency seams (mirrors the `UpdatePost*` deps shape in features/post) ----

/** Deps for the ingest application service (beacon → normalize → sink). */
export interface IngestDeps {
  clock: ClockPort;
  ids: IdGeneratorPort;
  sink: AnalyticsSinkPort;
  config: AnalyticsConfigPort;
  hooks?: AnalyticsHooks;
}

// ---- Errors (empty subclasses, matching the feature-module convention) ----

export class AnalyticsDisabledError extends Error {}
export class AnalyticsValidationError extends Error {}
export class AnalyticsPiiRejectedError extends Error {}
export class AnalyticsWorkspaceUnresolvedError extends Error {}

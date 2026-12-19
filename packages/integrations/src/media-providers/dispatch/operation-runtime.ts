import { fromThrown, type FailureRecord } from '@jini-ai/core/redaction';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import type { RequiredArgs, OptionalArgs } from '../../args.js';
import { partitionArgs } from '../../args.js';
/**
 * The submit-then-poll runtime: the piece that turns a `PollingVendorAdapter` plus an
 * `AsyncOperationStore` into an operation that survives a restart.
 *
 * ## Persist first, then race
 *
 * `startOperation` writes the operation row **before** it issues any HTTP call, then races the
 * in-flight submit against a short interactive grace window. If the vendor answers in time the
 * caller gets `{done: true, result}` in the same round trip — indistinguishable from the
 * synchronous tier. If it does not, the caller gets `{done: false, operationId}` and the *same*
 * in-flight request keeps running and writes its own outcome into the row.
 *
 * That ordering is what makes crash safety fall out for free rather than being bolted on: there is
 * no window in which work exists only inside a process. It is also why this is a race and not a
 * fork — there is exactly one submit code path, and `expectedLatencyClass` only decides how long
 * the caller is willing to wait on it, never what happens.
 *
 * Human callers and agents get the identical contract: a result, or an id to come back with.
 *
 * ## What is deliberately NOT here
 *
 * No scheduler. `pollDueOperations` is a single leased tick a host drives from whatever timer or
 * queue it already runs — this package performs no I/O of its own beyond the vendor calls it is
 * handed a guarded `httpClient` and `guardedFetch` for, a standing invariant across `@jini-ai/integrations/media-providers`.
 */
import { FETCH_TIMEOUT_MS } from '@jini-ai/core/net';

import { fetchMediaOutbound, requireMediaGuardedFetch, requireMediaHttpClient } from './outbound.js';
import type { MediaOutboundOptions } from './outbound.js';

import type {
  AsyncOperationError,
  AsyncOperationPatch,
  AsyncOperationRecord,
  AsyncOperationStore,
} from './async-operation-store.js';
import type { AnyPollingVendorAdapter, PollingVendorAdapter, PollOutcome, RequestSigner, SubmitOutcome, UnsignedVendorRequest } from './polling-adapter.js';
import type { RenderContext, RenderResult } from './types.js';

/** Interactive budget for the inline attempt. Deliberately NOT `FETCH_TIMEOUT_MS.GENERATE` (10min) — that is the backstop for the *request*, this is the ceiling on making a human wait. */
export const DEFAULT_GRACE_MS = 4_000;
export const DEFAULT_MAX_ATTEMPTS = 60;
export const DEFAULT_DEADLINE_MS = 15 * 60_000;
export const DEFAULT_POLL_INTERVAL_MS = 5_000;
/**
 * Backoff between retries of the write that records a vendor job handle after a successful
 * submit. A handle that made it past the vendor round trip must not be dropped just because the
 * very next write is transiently unlucky — see `startOperation`'s post-submit persistence.
 */
export const DEFAULT_PERSIST_RETRY_DELAYS_MS: readonly number[] = [50, 150, 400];

/** The lease identity used by boot recovery's claim-then-release read, distinct from any real worker. */
const RECOVERY_LEASE_OWNER = '__recovery__';

export interface OperationRuntimeDeps extends MediaOutboundOptions {
  readonly store: AsyncOperationStore;
  readonly signer: RequestSigner;
  readonly clock?: () => number;
  readonly newId?: () => string;
  /** Called even when the grace window closed before persistence failed. */
  readonly onPersistenceFailure?: (info: { operationId: string; failure: FailureRecord }) => void;
  /** Overrides `DEFAULT_PERSIST_RETRY_DELAYS_MS`. Tests pass a short/empty array to avoid real delays. */
  readonly persistRetryDelaysMs?: readonly number[];
}

export interface StartOperationParams<Meta> {
  readonly adapter: PollingVendorAdapter<Meta>;
  readonly ctx: RenderContext;
  readonly providerId: string;
  readonly routeKey: string;
  readonly ownerRef: string;
  readonly maxAttempts?: number;
  readonly deadlineMs?: number;
  readonly graceMs?: number;
}

export type StartOperationOutcome =
  | { readonly done: true; readonly operationId: string; readonly result: RenderResult }
  | { readonly done: false; readonly operationId: string; readonly failure?: FailureRecord };

function resultToPayload(result: RenderResult) {
  return {
    bytesBase64: result.bytes.toString('base64'),
    providerNote: result.providerNote,
    ...(result.suggestedExt !== undefined ? { suggestedExt: result.suggestedExt } : {}),
  };
}

function toOperationError(error: unknown): AsyncOperationError & { failure: FailureRecord } {
  const failure = fromThrown({ error }, { code: 'MEDIA_OPERATION_FAILED' });
  const message = failure.vendorMessage ?? failure.code;
  return { message, failure, ...(failure.status && { status: failure.status }),
    ...(failure.code !== 'MEDIA_OPERATION_FAILED' && { code: failure.code }) };
}

async function performSigned(
  deps: OperationRuntimeDeps,
  request: UnsignedVendorRequest<unknown>,
  timeoutMs: number,
): Promise<Response> {
  const signed = await deps.signer({ request: request });
  return fetchMediaOutbound({ url: signed.url, timeoutMs, httpClient: requireMediaHttpClient(deps), guardedFetch: requireMediaGuardedFetch(deps) }, { ...deps, init: signed.init });
}

/** Thread only the outbound capability into parsers; stores and signers remain runtime-private.
 *  Both callers parse a response that `performSigned` just fetched through the client, so the client
 *  and guarded fetch are always present here; the `requireMedia*` helpers state that invariant instead of branching on it. */
function withRuntimeOutbound({ ctx, deps }: { ctx: RenderContext; deps: OperationRuntimeDeps }): RenderContext {
  return {
    ...ctx,
    httpClient: requireMediaHttpClient(deps),
    guardedFetch: requireMediaGuardedFetch(deps),
    ...(deps.allowPrivateNetwork === undefined ? {} : { allowPrivateNetwork: deps.allowPrivateNetwork }),
    ...(deps.outboundMessages === undefined ? {} : { outboundMessages: deps.outboundMessages }),
  };
}

/** Issues the submit call and parses it. Isolated from persistence so callers can tell "nothing was obtained from the vendor" apart from "a handle was obtained but recording it failed" — only the former is safe to treat as terminal. */
async function submitAndParse<Meta>(
  deps: OperationRuntimeDeps,
  params: StartOperationParams<Meta>,
): Promise<{ readonly ok: true; readonly outcome: SubmitOutcome } | { readonly ok: false; readonly error: unknown }> {
  try {
    const request = params.adapter.buildSubmitRequest({ ctx: params.ctx });
    const resp = await performSigned(deps, request as UnsignedVendorRequest<unknown>, FETCH_TIMEOUT_MS.GENERATE);
    const outcome = await params.adapter.parseSubmitResponse({ resp: resp, ctx: withRuntimeOutbound({ ctx: params.ctx, deps }), request: request });
    return { ok: true, outcome };
  } catch (error) {
    return { ok: false, error };
  }
}

/**
 * Applies a store patch, retrying on failure per `retryDelaysMs`. Never throws — callers past
 * this point already hold a real vendor job handle or a finished result, so the write is retried
 * rather than let a transient failure fall through to a `'failed'` label that would erase it.
 *
 * @returns Whether the write eventually succeeded. On `false`, the row is left exactly as it was
 *   before this call — for the post-submit write, that means `'submitted'`, which
 *   `recoverAfterRestart`'s crash-gap handling already knows how to reconcile safely, rather than
 *   a `'failed'` row that recovery ignores as terminal.
 * @complexity O(retryDelaysMs.length) store round trips in the worst case.
 */
async function persistWithRetry(
  store: AsyncOperationStore,
  operationId: string,
  patch: AsyncOperationPatch,
  retryDelaysMs: readonly number[],
): Promise<boolean> {
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    try {
      await store.update({ id: operationId, patch: patch });
      return true;
    } catch {
      if (attempt === retryDelaysMs.length) return false;
      await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt]));
    }
  }
  return false;
}

function reportPersistenceFailure(deps: OperationRuntimeDeps, operationId: string, failure: FailureRecord): void {
  if (deps.onPersistenceFailure) {
    try { deps.onPersistenceFailure({ operationId, failure }); return; }
    catch { /* Retain the original diagnostic if the host reporter fails. */ }
  }
  createConsoleLogger({ prefix: '' }).error({ message: 'Could not persist media operation failure' }, { meta: { operationId, failure } });
}

/**
 * Persists the operation row, issues the submit, and races it against the grace window.
 *
 * @returns `{done: true, result}` when the vendor finished inside the grace window, else
 *   `{done: false, operationId}` — the row is already durable in both cases.
 * @complexity O(1) plus one vendor round trip.
 */
export async function startOperation<Meta>(required: RequiredArgs<OperationRuntimeDeps> & RequiredArgs<StartOperationParams<Meta>>, optional: OptionalArgs<OperationRuntimeDeps> & OptionalArgs<StartOperationParams<Meta>> = {}
): Promise<StartOperationOutcome> {
  const deps: OperationRuntimeDeps = { ...required, ...optional };
  const params: StartOperationParams<Meta> = { ...required, ...optional };
  const now = deps.clock ?? Date.now;
  const newId = deps.newId ?? (() => `op_${globalThis.crypto.randomUUID().slice(0, 8)}_${now()}`);
  const startedAt = now();
  const operationId = newId();

  // Before any HTTP call — this ordering IS the crash-safety mechanism.
  await deps.store.create(...partitionArgs({ value: {
    id: operationId,
    providerId: params.providerId,
    routeKey: params.routeKey,
    ownerRef: params.ownerRef,
    maxAttempts: params.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    deadlineAt: startedAt + (params.deadlineMs ?? DEFAULT_DEADLINE_MS),
    nextPollAt: startedAt,
}, requiredKeys: ["id", "providerId", "routeKey", "ownerRef", "maxAttempts", "deadlineAt"] }));

  const settle = (async (): Promise<StartOperationOutcome> => {
    const submitted = await submitAndParse(deps, params);
    if (!submitted.ok) {
        const error = toOperationError(submitted.error);
        // Retry the store write only. Never resubmit a possibly billable request.
        const saved = await persistWithRetry(deps.store, operationId, { status: 'failed', error },
          deps.persistRetryDelaysMs ?? DEFAULT_PERSIST_RETRY_DELAYS_MS);
        const failure = error.failure;
        if (!saved) reportPersistenceFailure(deps, operationId, failure);
        return { done: false, operationId, failure };
    }
    const { outcome } = submitted;
    // Past this point a vendor job handle exists (or the job already finished) — losing either
    // to a transient store write is strictly worse than the failure it would otherwise record,
    // so the write is retried before anything is allowed to fall back to a `'failed'` label.
    const patch: AsyncOperationPatch = outcome.kind === 'complete'
        ? { status: 'succeeded', result: resultToPayload(outcome.result) }
        : { status: 'polling', state: outcome.state, nextPollAt: now() + (outcome.retryAfterMs ?? DEFAULT_POLL_INTERVAL_MS) };
    await persistWithRetry(deps.store, operationId, patch, deps.persistRetryDelaysMs ?? DEFAULT_PERSIST_RETRY_DELAYS_MS);
    // Even on exhausted retries there is nothing safer left to do here: the row stays exactly as
    // `create()` left it (`'submitted'`), and `recoverAfterRestart`'s crash-gap handling exists
    // precisely for a row whose outcome could not be confirmed durable.
    if (outcome.kind === 'complete')
        return { done: true, operationId, result: outcome.result };
    return { done: false, operationId };
})();

  const graceMs = params.graceMs ?? DEFAULT_GRACE_MS;
  // A `'slow'` vendor is not worth making anyone wait on: the race is still the same single code
  // path, its window is just zero.
  const effectiveGraceMs = params.adapter.expectedLatencyClass === 'slow' ? 0 : graceMs;

  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  const grace = new Promise<StartOperationOutcome>((resolve) => {
    graceTimer = setTimeout(() => resolve({ done: false, operationId }), effectiveGraceMs);
  });

  try {
    // The losing side is never cancelled — an abandoned submit keeps running and settles the row
    // the caller already holds an id for.
    return await Promise.race([settle, grace]);
  } finally {
    if (graceTimer) clearTimeout(graceTimer);
    // The caller may have walked away; the row still gets written, but an unobserved rejection
    // must not take the process down.
    void settle.catch(() => undefined);
  }
}

export interface PollDueParams {
  /** Resolves the adapter registered for a row's `(providerId, routeKey)`. */
  readonly adapters: (required: { providerId: string; routeKey: string }) => AnyPollingVendorAdapter | undefined;
  /** Rehydrates the render context for a row. The row deliberately does not persist the context — it can hold reference-image data URLs, and none of it is needed to identify the vendor-side job. */
  readonly resolveContext: (row: AsyncOperationRecord) => RenderContext;
  readonly leaseOwner: string;
  readonly leaseMs: number;
  readonly limit?: number;
}

export interface PollDueStats {
  readonly claimed: number;
  readonly completed: number;
  readonly failed: number;
  readonly pending: number;
  readonly unknown: number;
}

/**
 * One leased worker tick: claims every due operation, advances each by exactly one vendor poll,
 * and releases the lease. Safe to run concurrently on several workers — `claimDue` is the
 * exclusion mechanism.
 *
 * Both bounds are enforced here, and in this order: the absolute deadline is checked *before* any
 * vendor call (a blown deadline must not cost another request), the attempt cap after it.
 *
 * @complexity O(k) vendor round trips for k claimed operations.
 */
export async function pollDueOperations(required: RequiredArgs<OperationRuntimeDeps> & RequiredArgs<PollDueParams>, optional: OptionalArgs<OperationRuntimeDeps> & OptionalArgs<PollDueParams> = {}): Promise<PollDueStats> {
  const deps: OperationRuntimeDeps = { ...required, ...optional };
  const params: PollDueParams = { ...required, ...optional };
  const now = deps.clock ?? Date.now;
  const claimed = await deps.store.claimDue(...partitionArgs({ value: {
    now: now(),
    leaseOwner: params.leaseOwner,
    leaseMs: params.leaseMs,
    ...(params.limit !== undefined ? { limit: params.limit } : {}),
}, requiredKeys: ["now", "leaseOwner", "leaseMs"] }));

  const tally: Record<PollBucket, number> = { completed: 0, failed: 0, pending: 0, unknown: 0 };
  for (const row of claimed) {
    tally[await advanceClaimedRow({ row, deps, params, now })] += 1;
  }
  return { claimed: claimed.length, ...tally };
}

/** The `PollDueStats` counter a single claimed row lands in. */
type PollBucket = 'completed' | 'failed' | 'pending' | 'unknown';

/** What one tick decided for one row: the patch to write and the counter it lands in. */
interface RowVerdict {
  readonly bucket: PollBucket;
  readonly patch: AsyncOperationPatch;
}

interface ClaimedRowArgs {
  readonly row: AsyncOperationRecord;
  readonly deps: OperationRuntimeDeps;
  readonly params: PollDueParams;
}

/**
 * Advances one claimed row by one tick, writes the verdict, and always releases the lease.
 * Any throw — vendor transport, adapter, or the verdict write itself — becomes a pollable retry.
 */
async function advanceClaimedRow(required: ClaimedRowArgs & { now: () => number }): Promise<PollBucket> {
  const { row, deps, params, now } = required;
  // Every write below is fenced on the lease this tick claimed: if it expired and another
  // worker has since reclaimed (or finished) the row, this write must not clobber that newer
  // outcome — see `AsyncOperationUpdateOptions`.
  const fence = { options: { leaseOwner: params.leaseOwner } };
  let bucket: PollBucket;
  try {
    const verdict = await decideRow({ row, deps, params, at: now() });
    await deps.store.update({ id: row.id, patch: verdict.patch }, fence);
    bucket = verdict.bucket;
  } catch (error) {
    // A transport failure is not a vendor verdict: keep the row pollable and let the attempt cap
    // or the deadline end it, rather than reporting a definitive failure we cannot support.
    await deps.store.update({ id: row.id, patch: {
      status: 'polling',
      attempts: row.attempts + 1,
      nextPollAt: now() + DEFAULT_POLL_INTERVAL_MS,
      error: toOperationError(error),
    } }, fence);
    bucket = 'pending';
  } finally {
    await deps.store.releaseLease({ id: row.id, leaseOwner: params.leaseOwner });
  }
  return bucket;
}

/**
 * Both bounds are checked before any vendor call, and in this order: the absolute deadline (a
 * blown deadline must not cost another request), then the attempt cap, then the adapter lookup.
 */
async function decideRow(required: ClaimedRowArgs & { at: number }): Promise<RowVerdict> {
  const { row, deps, params, at } = required;
  const bound = boundsVerdict({ row, at });
  if (bound) return bound;

  const adapter = params.adapters({ providerId: row.providerId, routeKey: row.routeKey });
  if (!adapter) {
    return {
      bucket: 'failed',
      patch: {
        status: 'failed',
        error: { message: `no polling adapter registered for "${row.providerId}" / "${row.routeKey}"`, code: 'NO_ADAPTER' },
      },
    };
  }

  const ctx = params.resolveContext(row);
  const state = row.state ?? {};
  const request = adapter.buildPollRequest({ state, ctx });
  // Credentials are resolved here, on this tick — never read from the row.
  const resp = await performSigned(deps, request as UnsignedVendorRequest<unknown>, FETCH_TIMEOUT_MS.QUICK);
  const outcome = await adapter.parsePollResponse({ resp, ctx: withRuntimeOutbound({ ctx, deps }), state });
  return pollOutcomeVerdict({ outcome, attempts: row.attempts + 1, at });
}

/** The deadline / attempt-cap verdict for a row, or `undefined` when it is still within both bounds. */
function boundsVerdict({ row, at }: { row: AsyncOperationRecord; at: number }): RowVerdict | undefined {
  if (row.deadlineAt <= at) {
    return {
      bucket: 'unknown',
      patch: {
        status: 'unknown',
        error: {
          message: 'async operation passed its absolute deadline — vendor-side effect is undetermined',
          code: 'DEADLINE_EXPIRED',
        },
      },
    };
  }
  if (row.attempts >= row.maxAttempts) {
    return {
      bucket: 'failed',
      patch: {
        status: 'failed',
        error: {
          message: `async operation exhausted its ${row.maxAttempts} poll attempts without a terminal answer`,
          code: 'ATTEMPTS_EXHAUSTED',
        },
      },
    };
  }
  return undefined;
}

/** Maps a vendor poll answer to the row patch, counting this poll as attempt number `attempts`. */
function pollOutcomeVerdict({ outcome, attempts, at }: { outcome: PollOutcome; attempts: number; at: number }): RowVerdict {
  if (outcome.kind === 'complete') {
    return { bucket: 'completed', patch: { status: 'succeeded', attempts, result: resultToPayload(outcome.result) } };
  }
  if (outcome.kind === 'failed') {
    return {
      bucket: 'failed',
      patch: {
        status: 'failed',
        attempts,
        error: toOperationError(outcome),
      },
    };
  }
  return {
    bucket: 'pending',
    patch: { status: 'polling', attempts, nextPollAt: at + (outcome.retryAfterMs ?? DEFAULT_POLL_INTERVAL_MS) },
  };
}

export interface RecoverParams {
  readonly adapters: (required: { providerId: string; routeKey: string }) => AnyPollingVendorAdapter | undefined;
  readonly now?: number;
}

export interface RecoverResult {
  readonly leasesReleased: number;
  readonly deadlineExpired: number;
  /** Rows whose submit may or may not have reached the vendor and cannot be safely re-issued. */
  readonly unknownCrashGap: number;
  /** Rows whose adapter declares its submit idempotent — left `submitted` for the host to re-issue. */
  readonly resubmittable: readonly string[];
}

/**
 * Boot-time recovery. Releases dead leases and expires blown deadlines via the store, then handles
 * the one case the store cannot decide alone: a row still at `submitted`, meaning the process died
 * between persisting the row and learning whether the vendor accepted the submit.
 * Run before polling workers start: recovery enumerates through claims, not a concurrent read.
 *
 * Retry safety is gated on idempotency, not assumed. An adapter that has not declared
 * `submitIsIdempotent` sends that row to `unknown` for reconciliation — media generation is billed
 * per call, so a silent re-issue can double a real charge.
 *
 * @complexity O(n) in stored operations.
 */
export async function recoverAfterRestart(required: RequiredArgs<OperationRuntimeDeps> & RequiredArgs<RecoverParams>, optional: OptionalArgs<OperationRuntimeDeps> & OptionalArgs<RecoverParams> = {}): Promise<RecoverResult> {
  const deps: OperationRuntimeDeps = { ...required, ...optional };
  const params: RecoverParams = { ...required, ...optional };
  const at = params.now ?? (deps.clock ?? Date.now)();
  const reconciled = await deps.store.reconcileOnBoot({ now: at });

  const resubmittable: string[] = [];
  let unknownCrashGap = 0;

  for (const row of await collectSubmitted(deps.store)) {
    const adapter = params.adapters({ providerId: row.providerId, routeKey: row.routeKey });
    if (adapter?.submitIsIdempotent === true) {
      resubmittable.push(row.id);
      continue;
    }
    await deps.store.update({ id: row.id, patch: {
        status: 'unknown',
        error: {
            message: 'process died before the vendor submit was confirmed, and this adapter does not declare the submit idempotent — reconcile manually rather than risk a duplicate charge',
            code: 'CRASH_GAP_NOT_IDEMPOTENT',
        },
    } });
    unknownCrashGap += 1;
  }

  return { ...reconciled, unknownCrashGap, resubmittable };
}

/**
 * The `submitted` rows a restart orphaned. The store has no claim-free, all-owner read path,
 * so recovery enumerates non-terminal rows through zero-duration `claimDue` leases at the
 * maximum time horizon and releases every claim, including rows already polling. This can
 * supersede live leases; the host must run boot recovery before starting polling workers.
 */
async function collectSubmitted(store: AsyncOperationStore): Promise<AsyncOperationRecord[]> {
  const seen = new Map<string, AsyncOperationRecord>();
  for (const row of await store.claimDue(...partitionArgs({ value: { now: Number.MAX_SAFE_INTEGER, leaseOwner: RECOVERY_LEASE_OWNER, leaseMs: 0, limit: Number.MAX_SAFE_INTEGER }, requiredKeys: ["now", "leaseOwner", "leaseMs"] }))) {
    if (row.status === 'submitted') seen.set(row.id, row);
    await store.releaseLease({ id: row.id, leaseOwner: RECOVERY_LEASE_OWNER });
  }
  return [...seen.values()];
}

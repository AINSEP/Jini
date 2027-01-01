/**
 * @file Named ways to let a failure go, each saying which kind it is. They replace anonymous
 * `.catch(() => {})` handlers so the error gate can tell an intended choice from a swallowed error,
 * and so every use can be listed. None of these is a way back to silent swallowing: a site where a
 * failure should be visible reports it instead.
 */
import type { Logger } from '../primitives/logger-contract.js';
import type { ErrorClass } from './bindings.js';

/** Options of {@link orFallback} and {@link orFallbackSync}. */
export interface FallbackOptions {
  /** Receives the failure, for a caller that wants it counted or logged. A throw from it is ignored. */
  readonly observe?: (required: { error: unknown; step: string }) => void;
}

/**
 * Marks a promise handled: no unhandled-rejection report for it. Every awaiter of the original
 * promise still gets the rejection. For a promise whose failure its own owner already shows.
 * @complexity O(1).
 */
export function observed(required: { promise: PromiseLike<unknown> }, _optional: Record<string, never> = {}): void {
  required.promise.then(undefined, () => undefined);
}

/**
 * Resolves when the promise settles and never rejects. Only for a promise whose rejection another
 * named owner already receives (a queue tail waiting for the previous job).
 * @complexity O(1).
 */
export function afterSettled(required: { promise: PromiseLike<unknown> }, _optional: Record<string, never> = {}): Promise<void> {
  return Promise.resolve(required.promise).then(() => undefined, () => undefined);
}

function notify({ error, step }: { error: unknown; step: string }, optional: FallbackOptions): void {
  try { optional.observe?.({ error, step }); } catch { /* An observer cannot turn an optional probe into a failure. */ }
}

/**
 * Runs `work`; on ANY failure returns `fallback`. For an optional probe or a documented fallback,
 * where every failure means "no answer". `step` is a fixed label naming the probe; the gate lists it.
 * Where a real failure must not look like "absent", use {@link absentWhen} instead.
 * @complexity O(1) beyond `work`.
 */
export async function orFallback<Value>(required: { work: () => Value | PromiseLike<Value>; fallback: Value; step: string }, optional: FallbackOptions = {}): Promise<Value> {
  try { return await required.work(); }
  catch (error) { notify({ error, step: required.step }, optional); return required.fallback; }
}

/** {@link orFallback} for a synchronous `work` (browser storage that may throw). */
export function orFallbackSync<Value>(required: { work: () => Value; fallback: Value; step: string }, optional: FallbackOptions = {}): Value {
  try { return required.work(); }
  catch (error) { notify({ error, step: required.step }, optional); return required.fallback; }
}

/**
 * Runs cleanup. A failure is logged with its step (the log line carries the class and listed code,
 * a host sink the original) and is never thrown, so cleanup cannot replace the result it follows.
 * @complexity O(1) beyond `work`.
 */
export async function bestEffort(required: { work: () => unknown; step: string; logger: Pick<Logger, 'warn'> }, _optional: Record<string, never> = {}): Promise<void> {
  try { await required.work(); }
  catch (error) {
    try { required.logger.warn({ message: `[cleanup] ${required.step} failed` }, { meta: { step: required.step }, error }); }
    catch { /* A failing log sink cannot turn cleanup into a failure. */ }
  }
}

function isAbsence({ error, codes, kinds }: { error: unknown; codes: readonly string[]; kinds: readonly ErrorClass[] }): boolean {
  if (kinds.some(kind => error instanceof kind)) return true;
  const code: unknown = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === 'string' && codes.includes(code);
}

/**
 * Runs `work`; returns `undefined` only for the listed codes (`ENOENT`) or classes and RETHROWS
 * everything else, so a storage failure never reads as "not there".
 * @complexity O(codes + kinds) on the failure path.
 */
export async function absentWhen<Value>(
  required: { work: () => Value | PromiseLike<Value>; codes: readonly string[]; kinds: readonly ErrorClass[] }, _optional: Record<string, never> = {},
): Promise<Value | undefined> {
  try { return await required.work(); }
  catch (error) {
    if (isAbsence({ error, codes: required.codes, kinds: required.kinds })) return undefined;
    throw error;
  }
}

type TrackerFaultOptions = { readonly onFailure?: () => void };
type WorkOutcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

function trackerFailed({ onFailure }: TrackerFaultOptions): void {
  try { onFailure?.(); } catch { /* A diagnostic cannot change the work's outcome. */ }
}

/** Observe rejected thenables returned by a provider whose lifecycle methods are synchronous. */
export function observeTrackerReturn({ value }: { value: unknown }, optional: TrackerFaultOptions = {}): void {
  try {
    if (typeof (value as PromiseLike<unknown> | null)?.then === 'function') {
      void Promise.resolve(value).then(undefined, () => trackerFailed(optional));
    }
  } catch { trackerFailed(optional); }
}

/** Read a provider lifecycle value independently of the application work. */
export function readTrackerValue<T>({ read }: { read: () => T }, optional: TrackerFaultOptions = {}): T | undefined {
  try { return read(); } catch { trackerFailed(optional); return undefined; }
}

/** Start a tracker, containing invalid lifecycle shapes as well as failed starts. */
export function startTrackedLifecycle<T extends { end: (...args: never[]) => unknown; run?: unknown }>(
  { start }: { start: () => T },
  optional: TrackerFaultOptions & { readonly requireScope?: boolean } = {},
): T | undefined {
  let tracker: T | undefined;
  try {
    tracker = start();
    if (typeof tracker?.end === 'function' && validScope(tracker.run, optional.requireScope)) return tracker;
  } catch { /* The fallback also observes an invalid result whose lifecycle getter throws. */ }
  // Report one bad start, including when the malformed asynchronous return later rejects.
  observeTrackerReturn({ value: tracker });
  trackerFailed(optional);
  return undefined;
}

function validScope(run: unknown, requireScope: boolean | undefined): boolean {
  return typeof run === 'function' || (run === undefined && requireScope !== true);
}

/** Run work exactly once, even if the provider skips, repeats, or defers its synchronous callback. */
export function runInTracker<T>(
  { tracker, work }: { tracker: { run?<Value>(fn: () => Value): Value } | undefined; work: () => T },
  optional: TrackerFaultOptions = {},
): T {
  let outcome: WorkOutcome<T> | undefined;
  const once = (): T => {
    if (outcome === undefined) outcome = captureWork(work);
    if (outcome.ok) return outcome.value;
    throw outcome.error;
  };
  try {
    const returned = tracker?.run?.(once);
    if (outcome?.ok !== true || !Object.is(returned, outcome.value)) observeTrackerReturn({ value: returned }, optional);
  } catch (error) {
    if (!isWorkFailure({ outcome, error })) trackerFailed(optional);
  }
  return once();
}

function isWorkFailure<T>({ outcome, error }: { outcome: WorkOutcome<T> | undefined; error: unknown }): boolean {
  // A tracker can propagate a thrown primitive, including NaN, just as it propagates an Error.
  return outcome?.ok === false && Object.is(outcome.error, error);
}

function captureWork<T>(work: () => T): WorkOutcome<T> {
  try { return { ok: true, value: work() }; } catch (error) { return { ok: false, error }; }
}

/** Finish telemetry after the work has settled. Failure to end cannot change that settlement. */
export function settleTracker({ end }: { end: () => unknown }, optional: TrackerFaultOptions = {}): void {
  observeTrackerReturn({ value: readTrackerValue({ read: end }, optional) }, optional);
}

/** Describe a choice the caller already made. Only delivery failures are contained here. */
export function recordFallback(input: {
  port: { reportError?(input: { error: unknown; context: {
    operation: string; level: 'warning'; attributes: Record<string, string>;
  } }): unknown } | undefined;
  wanted: string; used: string; reasonCode: string; error: unknown;
}): void {
  /* The caller owns both the failure and the fallback. */
  const { wanted, used, reasonCode, error } = input;
  settleTracker({ end: () => input.port?.reportError?.({ error, context: {
    operation: 'fallback', level: 'warning', attributes: { wanted, used, reasonCode },
  } }) });
}

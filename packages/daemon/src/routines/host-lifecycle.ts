import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import type { RoutineDurablePersistence } from './types.js';
import type { RoutineStore } from './routine-store.js';
import type { RoutineService } from './scheduler.js';
import { createTimeoutScheduler, type SchedulerPort } from '../scheduler.js';

type Log = (entry: { event: string; error: unknown }) => void;
const defaultLog: Log = () => {};

function report(log: Log, event: string, error: unknown): void {
  // Storage exceptions can include private data. Give the log port a bounded diagnostic.
  try { log({ event, error: describeErrorForLog({ err: error }) }); } catch { /* A diagnostic must not prevent further cleanup. */ }
}

export interface OpenRoutineSidecarRequired<Handle> {
  readonly filePath: string;
  open(required: { filePath: string }): Handle;
  migrate(required: { handle: Handle }): Promise<unknown>;
  bind(required: { handle: Handle }): { store: RoutineStore; persistence: RoutineDurablePersistence };
  close(required: { handle: Handle }): void;
}

export type OpenRoutineSidecarResult =
  | { ok: true; store: RoutineStore; persistence: RoutineDurablePersistence; close: () => void }
  | { ok: false };

/** Open an owned handle, migrate it, then lend it to the store for the serving lifetime. */
export async function openRoutineSidecar<Handle>(
  required: OpenRoutineSidecarRequired<Handle>,
  { log = defaultLog }: { log?: Log } = {},
): Promise<OpenRoutineSidecarResult> {
  let owned: { handle: Handle } | undefined;
  try {
    owned = { handle: required.open({ filePath: required.filePath }) };
    await required.migrate(owned);
    const stores = required.bind(owned);
    const connection = owned;
    return { ok: true, ...stores, close: () => required.close(connection) };
  } catch (error) {
    report(log, 'routine-sidecar-open-failed', error);
    // An opener that threw before returning still owns any partially acquired resource.
    if (owned) {
      try { required.close(owned); } catch (closeError) { report(log, 'routine-sidecar-close-failed', closeError); }
    }
    return { ok: false };
  }
}

export interface DrainRoutineHostRequired {
  service: Pick<RoutineService, "quiesce" | "drainActive" | "stop">;
  persistence: Pick<RoutineDurablePersistence, "listInFlight" | "markInterrupted">;
  holderId: string;
  now: () => number;
}

export type RoutineTimers = SchedulerPort;
const nodeTimers = createTimeoutScheduler({}, { keepAlive: true });
const MAX_DRAIN_MS = 2_000;

/** Races the service's own drain against an injected timer so a stuck run can never hold shutdown open. */
async function boundedDrain({ service, timers }: { service: DrainRoutineHostRequired["service"]; timers: RoutineTimers }, _optional = {}): Promise<void> {
  let cancel: (() => void) | undefined;
  const timeout = new Promise<void>((resolve) => { cancel = timers.schedule({ delayMs: MAX_DRAIN_MS, callback: resolve }); });
  try {
    await Promise.race([service.drainActive({}, { timeoutMs: MAX_DRAIN_MS }), timeout]);
  } finally {
    cancel?.();
  }
}

/**
 * Shutdown order matters: quiesce first so no new slot is claimed, drain active runs for at most two
 * seconds, interrupt only THIS boot's leftovers (a passive window must never interrupt the owner's
 * live run; `markInterrupted` also expires their waiting approvals), stop and release the lease so a
 * peer can take over at once. The store's close phase owns closing the connection.
 */
export async function drainRoutineHost(
  { service, persistence, holderId, now }: DrainRoutineHostRequired,
  { timers = nodeTimers, log = defaultLog }: { timers?: RoutineTimers; log?: Log } = {},
): Promise<void> {
  const step = async (event: string, run: () => unknown) => {
    try { await run(); } catch (error) { report(log, event, error); }
  };
  await step("routine-quiesce-failed", () => service.quiesce({}, {}));
  await step("routine-drain-failed", () => boundedDrain({ service, timers }));
  await step("routine-interrupt-failed", () => {
    const runIds = persistence.listInFlight({}, {}).filter((run) => run.holderId === holderId).map((run) => run.id);
    if (runIds.length > 0) persistence.markInterrupted({ runIds, now: now(), holderId }, {});
  });
  await step("routine-stop-failed", () => service.stop({}, { releaseLease: true }));
}

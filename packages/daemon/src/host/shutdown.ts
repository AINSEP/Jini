import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import type { ListenerLease } from './bridge.js';
import type { AssistantHostRequired, Pad } from './ports.js';
import { forgetRun, type HostRun, type TurnState } from './turn.js';

type Shutdown = AssistantHostRequired<unknown, unknown, unknown>['shutdown'];
type HostResources<Scope> = { closeChats?: () => Promise<void>; state: TurnState<Scope>; listener: ListenerLease; shutdown: Shutdown; reporter: ErrorReporter };

async function beforeDeadline({ signal, work }: { signal: AbortSignal; work: Promise<void> }, _optional: Pad = {}): Promise<void> {
  let removeListener = () => {};
  const timeout = new Promise<never>((_, reject) => {
    const onAbort = (): void => { reject(signal.reason); };
    if (signal.aborted) { onAbort(); return; }
    signal.addEventListener('abort', onAbort, { once: true });
    removeListener = () => { signal.removeEventListener('abort', onAbort); };
  });
  try {
    await Promise.race([timeout, work]);
  } finally {
    removeListener();
  }
}

async function cancelAndDrain<Scope>(
  { state, run, signal }: { state: TurnState<Scope>; run: HostRun<Scope>; signal: AbortSignal },
  _optional: Pad = {},
): Promise<void> {
  const runId = run.id;
  const { lifecycle } = state;
  await lifecycle.cancel({ runId, reason: 'assistant host shutdown' });
  if (run.dispatched) {
    await lifecycle.waitForTerminal({ runId }, { signal });
  } else {
    // Before dispatch the host itself is the only owner that can commit a terminal outcome.
    await lifecycle.finish({ runId, status: 'cancelled', code: null, signal: null, resumable: false });
  }
  await run.audit?.flush({});
}

async function drainRuns<Scope>(
  { state, starting, signal }: { state: TurnState<Scope>; starting: readonly Promise<HostRun<Scope>>[]; signal: AbortSignal },
  _optional: Pad = {},
): Promise<void> {
  const results = await Promise.allSettled([
    ...Array.from(state.runs.values(), run => cancelAndDrain({ state, run, signal })),
    ...starting.map(pending => pending.then(run => cancelAndDrain({ state, run, signal }))),
  ]);
  const firstFailure = results.find(result => result.status === 'rejected');
  if (firstFailure) throw firstFailure.reason;
}

async function collectFailure(failures: unknown[], work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    failures.push(error);
  }
}

async function closeListener({ listener, deadline }: { listener: HostResources<unknown>['listener']; deadline: ReturnType<Shutdown['deadline']> | undefined }): Promise<void> {
  if (!deadline) return listener.close({});
  const { signal } = deadline;
  await beforeDeadline({ signal, work: listener.close({}, { signal }) });
}

export async function releaseHost<Scope>(
  { state, listener, shutdown, reporter, starting, closeChats }: HostResources<Scope> & { starting: readonly Promise<HostRun<Scope>>[] },
  _optional: Pad = {},
): Promise<void> {
  const failures: unknown[] = [];
  let deadline: ReturnType<Shutdown['deadline']> | undefined;
  await collectFailure(failures, async () => {
    deadline = shutdown.deadline({});
    const { signal } = deadline;
    await beforeDeadline({ signal, work: Promise.all([state.toolViews?.close({}), drainRuns({ state, starting, signal })]).then(() => {}) });
  });
  await collectFailure(failures, async () => {
    if (!closeChats) return;
    const work = closeChats();
    await (deadline ? beforeDeadline({ signal: deadline.signal, work }) : work);
  });
  for (const run of state.runs.values()) forgetRun({ state, run });
  state.starting.clear();
  await collectFailure(failures, () => closeListener({ listener, deadline }));
  await collectFailure(failures, async () => { deadline?.dispose({}); });
  if (failures.length !== 0) {
    reporter.record({ error: failures[0], step: 'Close assistant host', operation: 'assistant-host.close' });
  }
}

export function bindHostClose<Scope>(resources: HostResources<Scope>, _optional: Pad = {}): (required: Pad, optional?: Pad) => Promise<void> {
  const { state } = resources;
  let closing: Promise<void> | undefined;
  return (_required, _optional = {}) => {
    if (closing !== undefined) return closing;
    state.accepting = false;
    const starting = [...state.starting];
    closing = Promise.resolve().then(() => releaseHost({ ...resources, starting }));
    return closing;
  };
}

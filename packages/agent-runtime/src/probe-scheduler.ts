import { activeDiscoveryStage, DiscoveryProbeDenied, inDiscoveryStage } from './discovery-policy.js';

type Priority = 'version' | 'metadata';

/** Runs `work` on a later microtask unless `signal` was aborted while it waited in the queue. */
function startProbe<T>({ work, signal }: { work: () => Promise<T>; signal?: AbortSignal | undefined }): Promise<T> {
  return Promise.resolve().then(() => {
    if (signal?.aborted) throw new Error('Probe cancelled');
    return work();
  });
}

/** All metadata process adapters share one process-wide slot. Version checks precede queued
 * metadata, so expensive discovery cannot delay cheap availability checks. Actual chat runs
 * never use this queue. A slot is held until the child adapter settles, including cancellation.
 * @complexity O(q) queued selection, bounded by the runtime registry's probe count. */
export function createProbeScheduler(_input: Record<string, never>, _options: Record<string, never> = {}) {
  const queue: { priority: Priority; start: () => void }[] = [];
  let running = false;
  function drain(): void {
    if (running || !queue.length) return;
    const version = queue.findIndex(entry => entry.priority === 'version');
    const entry = queue.splice(version < 0 ? 0 : version, 1)[0]!;
    running = true; entry.start();
  }
  function release(): void {
    running = false;
    drain();
  }
  return function schedule<T>(
    { work }: { work: () => Promise<T> },
    { priority = 'metadata', signal }: { priority?: Priority; signal?: AbortSignal | undefined } = {},
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      queue.push({ priority, start: () => {
        startProbe({ work, signal }).then(resolve, reject).finally(release);
      } });
      drain();
    });
  };
}
const schedule = createProbeScheduler({});

/** Check the captured stage at execution, even for subprocesses queued inside an adapter. */
export function scheduleProbeProcess<T>(
  { work }: { work: () => Promise<T> },
  options: { priority?: Priority; signal?: AbortSignal | undefined } = {},
): Promise<T> {
  const scope = activeDiscoveryStage();
  // A queue slot can be released by a different scan; use the submitting call's context.
  if (!scope) return schedule({ work: () => inDiscoveryStage(undefined, work) }, options);
  return schedule({ work: () => inDiscoveryStage(scope, () => {
    scope.signal?.throwIfAborted();
    // A queue can outlive its scan. Neither cancellation nor a refusal may reach the executor.
    if (!scope.policy.allowProbe({ def: scope.def, stage: scope.stage })) throw new DiscoveryProbeDenied();
    return work();
  }) }, options);
}

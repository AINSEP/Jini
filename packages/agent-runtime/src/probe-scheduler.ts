import { AsyncLocalStorage } from 'node:async_hooks';
import { activeAgentId, inAgentScope, nextAgentTurn, noteAgentStarted, whenAgentTurnsChange } from './agent-turns.js';
import { activeDiscoveryStage, DiscoveryProbeDenied, inDiscoveryStage } from './discovery-policy.js';
import { pauseProbeClocks } from './probe-clock.js';

type Priority = 'version' | 'metadata';

interface QueuedProbe { priority: Priority; agentId: string | undefined; start: () => void }

/** Runs `work` on a later microtask unless `signal` was aborted while it waited in the queue. */
function startProbe<T>({ work, signal }: { work: () => Promise<T>; signal?: AbortSignal | undefined }): Promise<T> {
  return Promise.resolve().then(() => {
    if (signal?.aborted) throw new Error('Probe cancelled');
    return work();
  });
}

/** All metadata process adapters share one process-wide slot. Version checks precede queued
 * metadata, so expensive discovery cannot delay cheap availability checks. A held agent turn goes
 * ahead of both (see `agent-turns`). A chat run's own process never uses this queue; the checks made
 * before launching it do. A slot is held until the child adapter settles, including cancellation.
 * Time spent queued does not count against probe timeouts.
 * @complexity O(q) queued selection, bounded by the runtime registry's probe count. */
export function createProbeScheduler(_input: Record<string, never>, _options: Record<string, never> = {}) {
  const queue: QueuedProbe[] = [];
  let running = false;
  function drain(): void {
    if (running || !queue.length) return;
    const next = nextAgentTurn({ items: queue }, { urgent: entry => entry.priority === 'version' });
    if (next < 0) return whenAgentTurnsChange(drain);
    const entry = queue.splice(next, 1)[0]!;
    running = true;
    noteAgentStarted(entry);
    entry.start();
  }
  function release(): void {
    running = false;
    drain();
  }
  return function schedule<T>(
    { work }: { work: () => Promise<T> },
    { priority = 'metadata', signal }: { priority?: Priority; signal?: AbortSignal | undefined } = {},
  ): Promise<T> {
    // A slot is released in another agent's context, so the submitter's is captured here.
    const agentId = activeAgentId();
    const resumeClocks = pauseProbeClocks();
    return new Promise<T>((resolve, reject) => {
      const entry: QueuedProbe = { priority, agentId, start: () => {
        signal?.removeEventListener('abort', cancel);
        resumeClocks();
        startProbe({ work: () => inAgentScope({ agentId, work }), signal }).then(resolve, reject).finally(release);
      } };
      function cancel(): void {
        const index = queue.indexOf(entry);
        if (index >= 0) queue.splice(index, 1);
        resumeClocks();
        reject(new Error('Probe cancelled'));
      }
      if (signal?.aborted) return cancel();
      signal?.addEventListener('abort', cancel, { once: true });
      queue.push(entry);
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
  // Preserve the submitting request's active trace across the shared process slot.
  work = AsyncLocalStorage.bind(work);
  // A queue slot can be released by a different scan; use the submitting call's context.
  if (!scope) return schedule({ work: () => inDiscoveryStage(undefined, work) }, options);
  return schedule({ work: () => inDiscoveryStage(scope, () => {
    scope.signal?.throwIfAborted();
    // A queue can outlive its scan. Neither cancellation nor a refusal may reach the executor.
    if (!scope.policy.allowProbe({ def: scope.def, stage: scope.stage })) throw new DiscoveryProbeDenied();
    return work();
  }) }, options);
}

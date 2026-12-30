/**
 * @module approval-wait
 * Marks the time a run spends waiting for a person. A leaf module, so approval bindings can use it
 * without importing the executor.
 */
import { randomUUID } from 'node:crypto';
import { emitApprovalTiming } from '../../run-approval-timing.js';
import type { RunLifecycle } from '../../run-lifecycle.js';

/** Human decision time does not count toward the slow run notice. */
export async function duringApprovalWait<T>(scope: { readonly lifecycle: RunLifecycle }, runId: string, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  scope.lifecycle.suspendSlowRunNotice({ runId });
  const id = randomUUID();
  // A request that is already withdrawn adds no wait events to the run log.
  const logged = !signal.aborted;
  scope.lifecycle.noteApprovalWait?.({ runId, id, pending: true });
  if (logged) emitApprovalTiming(scope.lifecycle, runId, { id, pending: true });
  let resumed = false;
  const resume = () => {
    if (resumed) return;
    resumed = true;
    signal.removeEventListener('abort', resume);
    scope.lifecycle.resumeSlowRunNotice({ runId });
    scope.lifecycle.noteApprovalWait?.({ runId, id, pending: false });
    if (logged) emitApprovalTiming(scope.lifecycle, runId, { id, pending: false });
  };
  // Withdrawal ends the wait even if the host never settles its approval promise.
  signal.addEventListener('abort', resume, { once: true });
  if (signal.aborted) resume();
  try { return await work(); }
  finally { resume(); }
}

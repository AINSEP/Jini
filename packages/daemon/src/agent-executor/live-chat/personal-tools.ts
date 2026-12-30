/**
 * @module personal-tools
 * Binds the host's approval port for the person's own MCP tools to one owner turn, with the calls a
 * person approved along with the run's schedule.
 */
import { randomUUID } from 'node:crypto';
import type { PersonalToolBinding, RunRef } from '@jini-ai/core';
import { approvedWithSchedule } from '../../routines/action-gate.js';
import { emitApprovalTiming } from '../../run-approval-timing.js';
import type { AgentExecutorRunInput } from '../contracts.js';
import type { ExecutorScope } from '../launch.js';

/** Human decision time does not count toward the slow run notice. */
export async function duringApprovalWait<T>(scope: Pick<ExecutorScope, 'lifecycle'>, runId: string, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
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

export function personalToolBinding(
  { scope, input }: { scope: ExecutorScope; input: Pick<AgentExecutorRunInput, 'runId' | 'approvedSchedule'> },
): PersonalToolBinding | undefined {
  const port = scope.options.personalToolApproval;
  if (!port) return;
  const run: RunRef = { ...input.approvedSchedule, id: input.runId };
  return {
    approval: { approve: (call, context) => duringApprovalWait(scope, run.id, context.signal, () => port.approve(call, context)) },
    preapproved: call => approvedWithSchedule({ run, ...call }),
  };
}

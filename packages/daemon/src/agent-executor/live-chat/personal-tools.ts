/**
 * @module personal-tools
 * Binds the host's approval port for the person's own MCP tools to one owner turn, with the calls a
 * person approved along with the run's schedule.
 */
import type { PersonalToolBinding, RunRef } from '@jini-ai/core';
import { approvedWithSchedule } from '../../routines/action-gate.js';
import type { AgentExecutorRunInput } from '../contracts.js';
import type { ExecutorScope } from '../launch.js';
import { duringApprovalWait } from './approval-wait.js';

export { duringApprovalWait };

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

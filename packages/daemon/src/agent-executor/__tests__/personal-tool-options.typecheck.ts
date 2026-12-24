import { createAgentExecutor, type AgentExecutorRunInput, type CreateAgentExecutorOptions } from '../../index.js';

export function runWithPersonalToolApproval(
  required: Parameters<typeof createAgentExecutor>[0],
  run: Parameters<ReturnType<typeof createAgentExecutor>['run']>[0],
  personalToolApproval: NonNullable<CreateAgentExecutorOptions['personalToolApproval']>,
  approvedSchedule: NonNullable<AgentExecutorRunInput['approvedSchedule']>,
): Promise<void> {
  return createAgentExecutor(required, { personalToolApproval }).run(run, { approvedSchedule });
}

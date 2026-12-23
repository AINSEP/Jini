/**
 * @module personal-tools
 * Binds the host's approval port for the person's own MCP tools to one owner turn, with the calls a
 * person approved along with the run's schedule.
 */
import type { PersonalToolApprovalPort, PersonalToolBinding, RunRef } from '@jini-ai/core';
import { approvedWithSchedule } from '../../routines/action-gate.js';
import type { AgentExecutorRunInput } from '../contracts.js';
import type { ExecutorScope } from '../launch.js';

/** A quiet run that is waiting on a person is not a slow run. */
function watched({ port, scope, runId }: { port: PersonalToolApprovalPort; scope: ExecutorScope; runId: string }): PersonalToolApprovalPort {
  return {
    async approve(call, context) {
      scope.lifecycle.suspendSlowRunNotice({ runId });
      const { signal } = context;
      let resumed = false;
      const resume = () => {
        if (resumed) return;
        resumed = true;
        signal.removeEventListener('abort', resume);
        scope.lifecycle.resumeSlowRunNotice({ runId });
      };
      // Withdrawal ends the wait even if the host never settles its approval promise.
      signal.addEventListener('abort', resume, { once: true });
      if (signal.aborted) resume();
      try { return await port.approve(call, context); }
      finally { resume(); }
    },
  };
}

export function personalToolBinding(
  { scope, input }: { scope: ExecutorScope; input: Pick<AgentExecutorRunInput, 'runId' | 'approvedSchedule'> },
): PersonalToolBinding | undefined {
  const port = scope.options.personalToolApproval;
  if (!port) return;
  const run: RunRef = { ...input.approvedSchedule, id: input.runId };
  return {
    approval: watched({ port, scope, runId: input.runId }),
    preapproved: call => approvedWithSchedule({ run, ...call }),
  };
}

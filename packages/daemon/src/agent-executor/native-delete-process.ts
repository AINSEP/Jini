import { describeErrorForLog } from '@jini-ai/core';
import type { SpawnAgentChildProcessResult } from './contracts.js';
import type { ExecutorScope, StagedLaunch } from './launch.js';
import { deleteApprovalBinding, runDeletePort } from './live-chat/binding.js';
import { LiveChatLaunchError } from './live-chat/errors.js';

const missingHook = 'NATIVE_DELETE_HOOK_UNAVAILABLE: The agent could not load its native delete approval hook.';

/** Some agents can install a pre-execution hook in their normal one-shot CLI mode. */
export async function prepareNativeDeleteProcess({ scope, staged }: { scope: ExecutorScope; staged: StagedLaunch }) {
  const { def, input } = staged.prepared.admitted;
  if (!scope.options.nativeDeleteApproval) return;
  const { nativeDeleteProcess } = scope.agentRuntime.strategies.for({ def });
  if (!nativeDeleteProcess) return;
  const hook = nativeDeleteProcess();
  const nativeDeleteApproval = deleteApprovalBinding(runDeletePort(scope.options.nativeDeleteApproval, input), scope.lifecycle, input.runId);
  try {
    const env = await hook.prepare(staged.childEnv);
    hook.begin({ input, staged: { closeToolConnection: undefined, ...(nativeDeleteApproval ? { nativeDeleteApproval } : {}) } });
    const unlisten = scope.lifecycle.onCancelRequested({ runId: input.runId, listener: () => hook.end() });
    const close = () => { unlisten(); void hook.close(); };
    return {
      env,
      watch(result: SpawnAgentChildProcessResult) {
        if (result.kind === 'error') return close();
        const { child } = result;
        const finished = () => {
          child.off('exit', finished);
          child.off('close', finished);
          try { if (!hook.isReady()) scope.logger.warn({ message: missingHook }); }
          finally { close(); }
        };
        child.once('exit', finished);
        child.once('close', finished);
      },
    };
  } catch (error) {
    await hook.close();
    scope.logger.warn({ message: `${missingHook} ${describeErrorForLog({ err: error })}` });
    throw new LiveChatLaunchError('The agent could not install its native delete approval hook. Check the agent CLI and try again.', 'DELETE_APPROVAL_UNAVAILABLE');
  }
}

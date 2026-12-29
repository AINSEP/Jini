import { describeErrorForLog } from '@jini-ai/core';
import type { SpawnAgentChildProcessResult } from './contracts.js';
import type { ExecutorScope, StagedLaunch } from './launch.js';
import { cannotDeleteNatively, deleteApprovalBinding, runDeletePort, waivesDeleteCard } from './live-chat/binding.js';
import { LiveChatLaunchError } from './live-chat/errors.js';

const missingHook = 'NATIVE_DELETE_HOOK_UNAVAILABLE: The agent could not load its native delete approval hook.';
const refusedRun = 'The agent could not load its native delete approval hook, so this run was stopped before it could delete without asking. '
  + 'Check that the agent CLI supports native delete approval and that the hook is enabled, then try again. (DELETE_APPROVAL_UNAVAILABLE)';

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
    // An ACP CLI answers `initialize` before it loads plugins, so its session checks right before the prompt instead.
    const gatesPrompt = def.streamFormat === 'acp-json-rpc' && !waivesDeleteCard(input) && !cannotDeleteNatively(input);
    return {
      env,
      ...(gatesPrompt ? { nativeDeleteReady: () => hook.isReady() } : {}),
      watch(result: SpawnAgentChildProcessResult) {
        if (result.kind === 'error') return close();
        const { child } = result;
        const stopUnheld = gatesPrompt ? () => {} : refuseUnheld({ scope, input, child, isReady: () => hook.isReady() });
        // These CLIs load their plugins before they print anything, so the first output settles it.
        if (!gatesPrompt) child.stdout?.once('data', stopUnheld);
        const finished = () => {
          child.off('exit', finished);
          child.off('close', finished);
          try { stopUnheld(); }
          finally { close(); }
        };
        child.once('exit', finished);
        child.once('close', finished);
      },
    };
  } catch (error) {
    await hook.close();
    scope.logger.warn({ message: `${missingHook} ${describeErrorForLog({ err: error })}` });
    // The same runs that may go on after a hook fails to load may start when it fails to install.
    if (waivesDeleteCard(input) || cannotDeleteNatively(input)) return;
    throw new LiveChatLaunchError('The agent could not install its native delete approval hook. Check the agent CLI and try again.', 'DELETE_APPROVAL_UNAVAILABLE');
  }
}

/** Stops a child whose hook never reported in, once. A run that may go without the card only logs it. */
function refuseUnheld({ scope, input, child, isReady }: {
  scope: ExecutorScope; input: StagedLaunch['prepared']['admitted']['input'];
  child: Extract<SpawnAgentChildProcessResult, { kind: 'ok' }>['child']; isReady: () => boolean;
}) {
  let settled = false;
  return () => {
    if (settled || isReady()) return;
    settled = true;
    scope.logger.warn({ message: missingHook });
    if (waivesDeleteCard(input) || cannotDeleteNatively(input)) return;
    child.kill('SIGKILL');
    // The run may already be terminal when the child ends before printing anything.
    void scope.lifecycle.emit({ runId: input.runId, input: { event: 'error', data: {
      error: { code: 'DELETE_APPROVAL_UNAVAILABLE', message: refusedRun }, message: refusedRun } } })
      .catch((error: unknown) => scope.logger.warn({ message: `${missingHook} ${describeErrorForLog({ err: error })}` }));
  };
}

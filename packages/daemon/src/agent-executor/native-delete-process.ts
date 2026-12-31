import { describeErrorForLog } from '@jini-ai/core';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { DeleteApprovalPort, LiveBinding } from '@jini-ai/core/contracts/agents/live-chat-session';
import type { Logger } from '@jini-ai/core/primitives';
import type { ChildProcess } from 'node:child_process';
import type { RunLifecycle } from '../run-lifecycle.js';
import { deleteApprovalBinding, waivesDeleteCard } from './live-chat/delete-approval.js';
import { LiveChatLaunchError } from './live-chat/errors.js';
import { deleteCardRefusalMessage } from './unasked-personal-tools.js';

const missingHook = 'NATIVE_DELETE_HOOK_UNAVAILABLE: The agent could not load its native delete approval hook.';

/** The end of a run whose hook never reported ready: its native tools were held off throughout. */
export const UNREADY_HOOK_MESSAGE = 'The agent could not load its native delete approval hook, so its shell and file-editing tools stayed off '
  + 'for this answer. Check that the agent CLI can load plugins, then try again. (DELETE_APPROVAL_UNAVAILABLE)';

/** The hook an agent stages into a one-shot child, as its launch strategy provides it. */
interface NativeDeleteHook {
  prepare(env: NodeJS.ProcessEnv, optional?: { holdUntilReady?: { cwd: string | undefined } }): Promise<NodeJS.ProcessEnv>;
  begin(binding: Pick<LiveBinding, 'input' | 'staged'>): void;
  isReady(): boolean;
  end(): void;
  close(): Promise<void>;
}

/** Only what this step reads from the executor, so it does not import back into the launch modules. */
interface NativeDeleteLaunch {
  readonly scope: {
    readonly options: { readonly nativeDeleteApproval?: DeleteApprovalPort };
    readonly lifecycle: RunLifecycle;
    readonly logger: Pick<Logger, 'warn'>;
    readonly agentRuntime: { readonly strategies: {
      for(required: { def: RuntimeAgentDef }): { readonly nativeDeleteProcess?: () => NativeDeleteHook };
    } };
  };
  readonly staged: {
    readonly childEnv: NodeJS.ProcessEnv;
    readonly prepared: { readonly admitted: { readonly def: RuntimeAgentDef; readonly input: LiveBinding['input'] & DeletePolicyInput } };
  };
}

type DeletePolicyInput = Parameters<typeof waivesDeleteCard>[0] & {
  nativeCapabilities?: { fileWrite?: boolean | undefined; shell?: boolean | undefined } | undefined;
};

/** The hook must be ready unless the person waived the card, or the run has no native way to delete. */
function requiresHook(input: DeletePolicyInput) {
  const { fileWrite, shell } = input.nativeCapabilities ?? {};
  return !waivesDeleteCard(input) && !(fileWrite === false && shell === false);
}

/**
 * A private config home with full access allows every tool that is on, so it starts only with the
 * delete approval hook in front of them. Returns why it can not, or undefined when it can or needs none.
 */
export function privateHomeDeleteRefusal({ scope, def, input }: {
  scope: {
    readonly options: { readonly nativeDeleteApproval?: DeleteApprovalPort };
    readonly agentRuntime: { readonly strategies: { for(required: { def: RuntimeAgentDef }): {
      readonly nativeDeleteProcess?: unknown; readonly liveChatWire?: { readonly nativeDeleteApproval?: unknown };
    } } };
  };
  def: RuntimeAgentDef;
  input: DeletePolicyInput & { permissionMode?: 'bypass' | 'restricted' | undefined; nativeToolAccess?: boolean | undefined };
}): string | undefined {
  if (input.permissionMode !== 'bypass' || input.nativeToolAccess === false || !requiresHook(input)) return;
  const { nativeDeleteProcess, liveChatWire } = scope.agentRuntime.strategies.for({ def });
  // A live session without the hook would run the same tools unasked.
  const hooked = nativeDeleteProcess && (!liveChatWire || liveChatWire.nativeDeleteApproval);
  const port = scope.options.nativeDeleteApproval;
  if (port && hooked) return;
  const cause = port ? 'this agent runtime can not load the delete approval hook' : 'this app passed no delete approval port';
  return `${deleteCardRefusalMessage({ agentName: def.name, cause })} (DELETE_APPROVAL_UNAVAILABLE)`;
}

/** Some agents can install a pre-execution hook in their normal one-shot CLI mode. */
export async function prepareNativeDeleteProcess({ scope, staged }: NativeDeleteLaunch) {
  const { def, input } = staged.prepared.admitted;
  if (!scope.options.nativeDeleteApproval) return undefined;
  const { nativeDeleteProcess } = scope.agentRuntime.strategies.for({ def });
  if (!nativeDeleteProcess) return undefined;
  const hook = nativeDeleteProcess();
  const nativeDeleteApproval = deleteApprovalBinding(scope.options.nativeDeleteApproval, scope.lifecycle, input.runId);
  const required = requiresHook(input);
  try {
    const env = await hook.prepare(staged.childEnv, required ? { holdUntilReady: { cwd: input.cwd } } : {});
    hook.begin({ input, staged: { closeToolConnection: undefined, ...(nativeDeleteApproval ? { nativeDeleteApproval } : {}) } });
    const unlisten = scope.lifecycle.onCancelRequested({ runId: input.runId, listener: () => hook.end() });
    const close = () => { unlisten(); void hook.close(); };
    return {
      env,
      ...(required ? { readiness: () => hook.isReady() } : {}),
      watch(result: { readonly kind: 'ok'; readonly child: ChildProcess } | { readonly kind: 'error'; readonly error: unknown }) {
        if (result.kind === 'error') {
          close();
          return;
        }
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

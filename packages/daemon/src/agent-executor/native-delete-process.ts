import { describeErrorForLog } from '@jini-ai/core';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { DeleteApprovalPort, LiveBinding } from '@jini-ai/core/contracts/agents/live-chat-session';
import type { Logger } from '@jini-ai/core/primitives';
import type { ChildProcess } from 'node:child_process';
import type { RunLifecycle } from '../run-lifecycle.js';
import { deleteApprovalBinding } from './live-chat/delete-approval.js';
import { LiveChatLaunchError } from './live-chat/errors.js';

const missingHook = 'NATIVE_DELETE_HOOK_UNAVAILABLE: The agent could not load its native delete approval hook.';

/** The hook an agent stages into a one-shot child, as its launch strategy provides it. */
interface NativeDeleteHook {
  prepare(env: NodeJS.ProcessEnv): Promise<NodeJS.ProcessEnv>;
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
    readonly prepared: { readonly admitted: { readonly def: RuntimeAgentDef; readonly input: LiveBinding['input'] } };
  };
}

/** Some agents can install a pre-execution hook in their normal one-shot CLI mode. */
export async function prepareNativeDeleteProcess({ scope, staged }: NativeDeleteLaunch) {
  const { def, input } = staged.prepared.admitted;
  if (!scope.options.nativeDeleteApproval) return undefined;
  const { nativeDeleteProcess } = scope.agentRuntime.strategies.for({ def });
  if (!nativeDeleteProcess) return undefined;
  const hook = nativeDeleteProcess();
  const nativeDeleteApproval = deleteApprovalBinding(scope.options.nativeDeleteApproval, scope.lifecycle, input.runId);
  try {
    const env = await hook.prepare(staged.childEnv);
    hook.begin({ input, staged: { closeToolConnection: undefined, ...(nativeDeleteApproval ? { nativeDeleteApproval } : {}) } });
    const unlisten = scope.lifecycle.onCancelRequested({ runId: input.runId, listener: () => hook.end() });
    const close = () => { unlisten(); void hook.close(); };
    return {
      env,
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

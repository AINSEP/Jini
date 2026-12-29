/** Which human approval ports one run can use. */
import type { PersonalToolApprovalPort } from '@jini-ai/core';
import { resolveLiveChatCapability, type RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { DeleteApprovalPort } from '@jini-ai/core/contracts/agents/live-chat-session';
import type { ExecutorScope, MutableRunInput } from './launch.js';

const UNATTENDED_DELETE: DeleteApprovalPort = {
  requestApproval: async () => ({ approved: false,
    reason: 'Nobody is watching this run. Delete from a chat where someone can approve the action.' }),
};

function unattendedPersonalPort(port?: PersonalToolApprovalPort): PersonalToolApprovalPort {
  return {
    ...(port?.observeResult ? { observeResult: port.observeResult.bind(port) } : {}),
    async approve(call) {
      // A custom host can supply the classification separately from its interactive card.
      if (port?.approveUnattended) return port.approveUnattended(call);
      return { approved: false,
        reason: `PERSONAL_TOOL_UNATTENDED: This run cannot review ${call.toolName}. Use it from a chat where someone can approve the action.` };
    },
  };
}

/** A supported hook makes it possible to retain connections and mediate each call. */
function personalHookAvailable(scope: ExecutorScope, def: RuntimeAgentDef): boolean {
  const { liveChatWire, personalApproval } = scope.agentRuntime.strategies.for({ def });
  return liveChatWire?.personalToolApproval === 'supported'
    || (resolveLiveChatCapability({ def }).transport === 'acp' && Boolean(personalApproval));
}

/** The scope this run launches with. A port given for the run replaces the executor's. */
export function scopeForRunApprovals(
  { scope, input }: { scope: ExecutorScope; input: MutableRunInput; def: RuntimeAgentDef },
): ExecutorScope {
  const { approvals } = input;
  if (!approvals) return scope;
  if (approvals !== 'unattended') {
    // A property passed as undefined is an omitted port: it must not remove the executor's.
    const given = Object.fromEntries(Object.entries(approvals).filter(([, port]) => port !== undefined));
    return { ...scope, options: { ...scope.options, ...given } };
  }
  // A chat's kept process belongs to that chat and cannot use this run's per-call refusal policy.
  input.liveChat = false;
  delete input.warmChat;
  const personal = unattendedPersonalPort(scope.options.personalToolApproval);
  return { ...scope, options: { ...scope.options, personalToolApproval: personal, nativeDeleteApproval: UNATTENDED_DELETE } };
}

/** Preserve requested connections wherever the adapter can pause calls before dispatch. */
export function applyUnattendedPolicy(
  { scope, input, def }: { scope: ExecutorScope; input: MutableRunInput; def: RuntimeAgentDef },
): void {
  if (input.approvals !== 'unattended') return;
  const { liveChatWire, mcpHome, cliIsolation } = scope.agentRuntime.strategies.for({ def });
  // A browser requires the live tool hook. The ACP personal server hook does not cover it.
  if (liveChatWire?.personalToolApproval !== 'supported') input.chromeIntegration = false;
  // When an adapter cannot hold calls, isolate its personal server configuration if it supports that.
  if (!personalHookAvailable(scope, def) && (mcpHome || cliIsolation?.strictMcp)) {
    input.nativeCapabilities = { ...input.nativeCapabilities, userMcp: false };
  }
}

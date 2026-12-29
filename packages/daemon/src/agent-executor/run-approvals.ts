/** Which human approval ports one run can use. */
import { classifyToolCallApproval, type PersonalToolApprovalPort, type PersonalToolCall } from '@jini-ai/core';
import { DEFAULT_APPROVAL_CARDS } from '@jini-ai/core/settings';
import { resolveLiveChatCapability, type RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { DeleteApprovalPort } from '@jini-ai/core/contracts/agents/live-chat-session';
import type { ExecutorScope, MutableRunInput } from './launch.js';
import { deletesWithoutAsking } from './live-chat/binding.js';

const UNATTENDED_DELETE: DeleteApprovalPort = {
  requestApproval: async () => ({ approved: false,
    reason: 'Nobody is watching this run. Delete from a chat where someone can approve the action.' }),
};

/** Whether deleting is the only thing a card would ask about. A call that also pays or sends, or cannot
 * be read, still needs a person. */
function asksOnlyAboutDeleting({ toolName, input: args, annotations }: PersonalToolCall) {
  const asks = (deletion: boolean) => classifyToolCallApproval({ toolName, args, annotations,
    settings: { ...DEFAULT_APPROVAL_CARDS, deletion }, priorUnknownApproval: 'executor-depth' }).confirmation !== 'none';
  return asks(true) && !asks(false);
}

function unattendedPersonalPort(port: PersonalToolApprovalPort | undefined, input: MutableRunInput): PersonalToolApprovalPort {
  return {
    ...(port?.observeResult ? { observeResult: port.observeResult.bind(port) } : {}),
    async approve(call) {
      const unasked = deletesWithoutAsking(input);
      // A custom host can supply the classification separately from its interactive card.
      if (port?.approveUnattended) {
        return unasked ? port.approveUnattended(call, { deletesWithoutAsking: true }) : port.approveUnattended(call);
      }
      if (unasked && asksOnlyAboutDeleting(call)) return { approved: true };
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
  const personal = unattendedPersonalPort(scope.options.personalToolApproval, input);
  // "Delete without asking" keeps the host's own port, path check included: it is answered without a person.
  const refuseDeletes = deletesWithoutAsking(input) ? {} : { nativeDeleteApproval: UNATTENDED_DELETE };
  return { ...scope, options: { ...scope.options, personalToolApproval: personal, ...refuseDeletes } };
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

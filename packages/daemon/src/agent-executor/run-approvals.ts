/**
 * @module run-approvals
 * Which approval cards one run has. An unattended run has nobody to answer one: it takes no live
 * session for a card, so it can not fail on one, and it does not get the person's own tools.
 */
import type { PersonalToolApprovalPort } from '@jini-ai/core';
import type { RuntimeAgentDef } from '@jini-ai/core/contracts/agents';
import type { ExecutorScope, MutableRunInput } from './launch.js';

const REFUSE_UNATTENDED: PersonalToolApprovalPort = {
  approve: async call => ({ approved: false,
    reason: `PERSONAL_TOOL_UNATTENDED: Nobody is watching this run, so it could not ask before using ${call.toolName}. Do this from a chat to approve it.` }),
};

/** The CLIs that app isolation can also start without the person's own MCP servers. */
function canDropPersonalMcp(scope: ExecutorScope, def: RuntimeAgentDef): boolean {
  const { mcpHome, cliIsolation } = scope.agentRuntime.strategies.for({ def });
  return Boolean(mcpHome || cliIsolation?.strictMcp);
}

/** The scope this run launches with. A port given for the run replaces the executor's. */
export function scopeForRunApprovals(
  { scope, input, def }: { scope: ExecutorScope; input: MutableRunInput; def: RuntimeAgentDef },
): ExecutorScope {
  const { approvals } = input;
  if (!approvals) return scope;
  if (approvals !== 'unattended') {
    // A property passed as undefined is an omitted port: it must not remove the executor's.
    const given = Object.fromEntries(Object.entries(approvals).filter(([, port]) => port !== undefined));
    return { ...scope, options: { ...scope.options, ...given } };
  }
  // A chat's kept process holds the person's servers and its cards, so this run does not join it.
  input.liveChat = false;
  delete input.warmChat;
  const { personalToolApproval: _personal, nativeDeleteApproval: _delete, ...options } = scope.options;
  return { ...scope, options: canDropPersonalMcp(scope, def)
    ? options
    : { ...options, personalToolApproval: REFUSE_UNATTENDED } };
}

/** What an unattended run does not load. Runs after the native policy check, so it adds no consent gate. */
export function applyUnattendedPolicy(
  { scope, input, def }: { scope: ExecutorScope; input: MutableRunInput; def: RuntimeAgentDef },
): void {
  if (input.approvals !== 'unattended') return;
  input.chromeIntegration = false;
  if (canDropPersonalMcp(scope, def)) input.nativeCapabilities = { ...input.nativeCapabilities, userMcp: false };
}

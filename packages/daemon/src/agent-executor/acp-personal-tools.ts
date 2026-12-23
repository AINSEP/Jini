/**
 * @module acp-personal-tools
 * The one adapter from an ACP agent's permission requests to the host's approval port for the
 * person's own MCP tools. It answers only for those tools; every other request keeps the host's
 * handler or the default policy. Only an explicit yes lets a call run, and only that once.
 */
import { askPersonalToolApproval, type PersonalToolBinding } from '@jini-ai/core';
import { personalToolContext, type PersonalToolTurn } from '../personal-tool-context.js';
import type { AcpPermissionDecision, AcpPermissionRequest } from '../ports/agent-runtime-sessions.js';

/** One of the person's MCP servers, with the start of the names the agent gives its tools. */
export interface AcpPersonalServer {
  readonly serverName: string;
  readonly toolPrefix: string;
}

export type AcpPersonalToolPermission = (request: AcpPermissionRequest) => Promise<AcpPermissionDecision> | undefined;

type Call = { serverName: string; toolName: string; callId: string };

/** The agent names a permission request after the tool; a shell request is titled with its command. */
function personalCall(request: AcpPermissionRequest, servers: readonly AcpPersonalServer[]): Call | undefined {
  const toolCall = request.toolCall;
  const name = typeof toolCall?.title === 'string' && toolCall.kind !== 'execute' ? toolCall.title : '';
  const [server] = servers
    .filter(({ toolPrefix }) => name.startsWith(toolPrefix) && name.length > toolPrefix.length)
    .sort((left, right) => right.toolPrefix.length - left.toolPrefix.length);
  if (!server) return;
  const callId = typeof toolCall?.toolCallId === 'string' ? toolCall.toolCallId : String(request.requestId);
  return { serverName: server.serverName, toolName: name.slice(server.toolPrefix.length), callId };
}

function choose(request: AcpPermissionRequest, kind: 'allow_once' | 'reject_once'): AcpPermissionDecision | undefined {
  const option = request.options.find(offered => offered.kind === kind);
  return option && { outcome: 'selected', optionId: option.optionId };
}

function argumentsOf(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

async function decide({ request, call, binding, turn }: {
  request: AcpPermissionRequest; call: Call; binding: PersonalToolBinding; turn: PersonalToolTurn;
}): Promise<AcpPermissionDecision> {
  const refused = choose(request, 'reject_once') ?? { outcome: 'cancelled' as const };
  const allowed = choose(request, 'allow_once');
  const input = argumentsOf(request.toolInput);
  // Nobody can approve a call whose arguments were never shown.
  if (!allowed || !input) return refused;
  const signal = request.signal ?? new AbortController().signal;
  const toolId = `mcp__${call.serverName}__${call.toolName}`;
  const { preapproved } = binding;
  const decision = await askPersonalToolApproval({ port: binding.approval, call: { ...call, input }, context: personalToolContext(
    { turn, signal },
    preapproved ? { preapproved: () => preapproved({ executionId: call.callId, toolId, input }) } : {},
  ) });
  return decision.approved && !signal.aborted ? allowed : refused;
}

export function acpPersonalToolPermission({ servers, binding, turn }: {
  servers: readonly AcpPersonalServer[]; binding: PersonalToolBinding; turn: PersonalToolTurn;
}): AcpPersonalToolPermission {
  return request => {
    const call = personalCall(request, servers);
    return call && decide({ request, call, binding, turn });
  };
}

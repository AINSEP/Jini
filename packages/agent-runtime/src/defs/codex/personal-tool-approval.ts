/**
 * @module codex/personal-tool-approval
 * What a Codex app-server thread needs to put the person's own MCP tool calls in front of the host's
 * approval port: granular approvals that allow only MCP prompts, and "prompt" mode on every
 * personal server. All of it goes in the thread request, so the person's config file is not touched.
 */
import {
  askPersonalToolApproval, type PersonalToolBinding, type PersonalToolCall,
} from '@jini-ai/core';
import type { Frame } from '@jini-ai/core/contracts/agents/live-chat-session';

/** The first Codex release whose MCP approval request names the tool. */
const MINIMUM = [0, 167, 0] as const;

const ASKING_POLICY = {
  granular: { sandbox_approval: false, rules: false, skill_approval: false, request_permissions: false, mcp_elicitations: true },
} as const;

/** Reads the release from the app-server's `userAgent`. An unreadable one counts as too old. */
export function codexCanAsk({ userAgent }: { userAgent: unknown }): boolean {
  const release = typeof userAgent === 'string' ? /\/(\d+)\.(\d+)\.(\d+)/.exec(userAgent)?.slice(1).map(Number) : undefined;
  if (!release) return false;
  const differs = MINIMUM.findIndex((part, index) => release[index] !== part);
  return differs < 0 || release[differs]! > MINIMUM[differs]!;
}

const table = (value: unknown): Frame => (value && typeof value === 'object' ? value as Frame : {});

/** Codex reads a JSON null as an empty string, so unset fields must be left out. */
function withoutNulls(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== null).map(([key, entry]) => [key, withoutNulls(entry)]));
}

/** A per-tool mode outranks the server's default, so each one is set to "prompt" as well. */
function promptingTools(tools: Frame) {
  const set = Object.entries(tools).filter(([, tool]) => table(tool).approval_mode != null);
  if (!set.length) return;
  return { ...table(withoutNulls(tools)), ...Object.fromEntries(set.map(([name, tool]) => [name, { ...table(withoutNulls(tool)), approval_mode: 'prompt' }])) };
}

/**
 * The `thread/start` and `thread/resume` fields that make Codex ask. `config` is the `config/read`
 * result. Undefined when a server name can not be written as a config path.
 */
export function codexAskingThreadParams({ config, hostServerName }: { config: unknown; hostServerName: string }): Frame | undefined {
  const overrides: Frame = {};
  for (const [name, server] of Object.entries(table(table(config).mcp_servers))) {
    if (name === hostServerName) continue;
    if (!/^[A-Za-z0-9_-]+$/.test(name)) return;
    overrides[`mcp_servers.${name}.default_tools_approval_mode`] = 'prompt';
    const tools = promptingTools(table(table(server).tools));
    if (tools) overrides[`mcp_servers.${name}.tools`] = tools;
  }
  return { approvalPolicy: ASKING_POLICY, approvalsReviewer: 'user', config: overrides };
}

/** Whether the thread took the asking policy; managed requirements can replace it. */
export function codexThreadAsks({ approvalPolicy }: { approvalPolicy: unknown }): boolean {
  return table(table(approvalPolicy).granular).mcp_elicitations === true;
}

/** The tool call an `mcpServer/elicitation/request` asks about. Undefined for a server's own form. */
function elicitedCall({ params, callId }: { params: Frame; callId: string }): PersonalToolCall | undefined {
  const meta = table(params._meta);
  if (meta.codex_approval_kind !== 'mcp_tool_call') return;
  const { serverName } = params;
  if (typeof serverName !== 'string' || typeof meta.tool_name !== 'string') return;
  return {
    callId, serverName, toolName: meta.tool_name, input: table(meta.tool_params),
    ...(meta.tool_annotations ? { annotations: table(meta.tool_annotations) } : {}),
    ...(typeof meta.tool_description === 'string' ? { description: meta.tool_description } : {}),
  };
}

type Turn = { conversationId: string; principalId: string; turnId: string };

/** The approval requests of one live session. */
export class CodexPersonalApprovals {
  private readonly asking = new Set<AbortController>();

  /** Withdraws the cards of a turn that has ended. */
  endTurn() {
    for (const turn of this.asking) turn.abort();
    this.asking.clear();
  }

  /** True only for a yes that arrived while the turn was still open. */
  async approve({ binding, params, callId, turn }: { binding: PersonalToolBinding; params: Frame; callId: string; turn: Turn }) {
    const call = elicitedCall({ params, callId });
    if (!call) return false;
    const open = new AbortController();
    this.asking.add(open);
    const toolId = `mcp__${call.serverName}__${call.toolName}`;
    const { preapproved } = binding;
    const decision = await askPersonalToolApproval({ port: binding.approval, call, context: {
      ...turn, signal: open.signal,
      ...(preapproved ? { preapproved: () => preapproved({ executionId: callId, toolId, input: call.input }) } : {}),
    } });
    this.asking.delete(open);
    return decision.approved && !open.signal.aborted;
  }
}

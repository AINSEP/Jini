/**
 * @module personal-tool-hook
 * Reads what Claude Code's `PreToolUse` hook and `mcp_status` reply say about a call to one of the
 * person's own MCP tools.
 */
import type { PersonalToolAnnotations, PersonalToolApprovalPort, PersonalToolCall } from '@jini-ai/core';
import type { Frame } from '@jini-ai/core/contracts/agents/live-chat-session';

export interface PersonalHookCall {
  readonly callId: string;
  /** Claude's full name for the tool, `mcp__<server>__<tool>`. */
  readonly toolId: string;
  readonly serverName: string;
  readonly toolName: string;
  readonly input: Readonly<Record<string, unknown>>;
}

export type ToolHints = ReadonlyMap<string, { readonly annotations?: PersonalToolAnnotations; readonly description?: string }>;

const record = (value: unknown): Frame => (value && typeof value === 'object' && !Array.isArray(value) ? value as Frame : {});
const list = (value: unknown): Frame[] => (Array.isArray(value) ? value.map(record) : []);

/** Claude writes server names into tool ids with anything outside `[A-Za-z0-9_-]` replaced. */
const idPart = (name: string): string => name.replace(/[^\w-]/g, '_');

/**
 * An MCP call that may be the person's own, or undefined for a built-in tool or one that can only be
 * the host's. Server names may themselves hold `__`, so a host-prefixed id with another `__` after
 * the prefix is returned too, for {@link resolveHookCall} to settle against the known servers.
 */
export function personalHookCall({ request, hostServerName, requestId }: { request: Frame; hostServerName: string; requestId: string }): PersonalHookCall | undefined {
  const input = record(request.input);
  const match = typeof input.tool_name === 'string' ? /^mcp__(.+?)__(.+)$/.exec(input.tool_name) : null;
  if (!match) return;
  const [toolId, serverName, toolName] = match as unknown as [string, string, string];
  const hostPrefix = `mcp__${idPart(hostServerName)}__`;
  const rest = toolId.slice(hostPrefix.length);
  if (toolId.startsWith(hostPrefix) && !rest.startsWith('_') && !rest.includes('__')) return;
  const callId = [request.tool_use_id, input.tool_use_id].find(value => typeof value === 'string' && value) as string | undefined;
  // Without a tool-use id, the control request still identifies this one execution.
  return { callId: callId ?? `control:${requestId}`, toolId, serverName, toolName, input: record(input.tool_input) };
}

/**
 * Names the server by the longest known name the tool id starts with. Undefined only when that is the
 * host server and it lists the tool; an unknown server stays personal.
 */
export function resolveHookCall(
  { call, body, hostServerName }: { call: PersonalHookCall; body: Frame | undefined; hostServerName: string },
): PersonalHookCall | undefined {
  const server = list(body?.mcpServers)
    .filter(entry => call.toolId.startsWith(`mcp__${idPart(String(entry.name))}__`))
    .sort((left, right) => String(right.name).length - String(left.name).length)[0];
  if (!server) return call;
  const serverName = String(server.name);
  const toolName = call.toolId.slice(`mcp__${idPart(serverName)}__`.length);
  if (serverName === hostServerName && list(server.tools).some(tool => tool.name === toolName)) return;
  return { ...call, serverName, toolName };
}

function annotationsOf(value: unknown): PersonalToolAnnotations {
  const raw = record(value);
  const hint = (name: 'readOnly' | 'destructive' | 'openWorld') => {
    const found = raw[`${name}Hint`] ?? raw[name];
    return typeof found === 'boolean' ? { [`${name}Hint`]: found } : {};
  };
  return { ...hint('readOnly'), ...hint('destructive'), ...hint('openWorld') };
}

/** Tool hints by full tool id. A reply in an unexpected shape yields no hints, never an error. */
export function toolHints({ body }: { body: Frame | undefined }): ToolHints {
  return new Map(list(body?.mcpServers).flatMap(server => list(server.tools).map(tool => {
    const description = typeof tool.description === 'string' ? { description: tool.description } : {};
    return [`mcp__${idPart(String(server.name))}__${String(tool.name)}`, { annotations: annotationsOf(tool.annotations), ...description }] as const;
  })));
}

/** Correlates the CLI's replies with approved calls on this live connection. */
export class PersonalToolReplies {
  readonly connection = {};
  private readonly pending = new Map<string, PersonalToolCall>();

  remember(call: PersonalToolCall): void {
    if (!call.connection) return;
    this.pending.set(call.callId, call);
    if (this.pending.size > 256) this.pending.delete(this.pending.keys().next().value!);
  }

  endTurn(): void { this.pending.clear(); }

  observe(frame: Frame, approval: PersonalToolApprovalPort | undefined): void {
    if (frame.type !== 'user' || !approval?.observeResult) return;
    for (const block of list(record(frame.message).content)) {
      if (block.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
      const call = this.pending.get(block.tool_use_id);
      this.pending.delete(block.tool_use_id);
      if (call) approval.observeResult(call, { content: block.content, isError: block.is_error === true });
    }
  }
}

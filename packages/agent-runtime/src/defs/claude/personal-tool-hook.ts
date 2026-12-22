/**
 * @module personal-tool-hook
 * Reads what Claude Code's `PreToolUse` hook and `mcp_status` reply say about a call to one of the
 * person's own MCP tools.
 */
import type { PersonalToolAnnotations } from '@jini-ai/core';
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
 * The person's own tool call in a hook request, or undefined for a built-in tool or one of the
 * host's own server, which the host's rules already cover.
 */
export function personalHookCall({ request, hostServerName }: { request: Frame; hostServerName: string }): PersonalHookCall | undefined {
  const input = record(request.input);
  const match = typeof input.tool_name === 'string' ? /^mcp__(.+?)__(.+)$/.exec(input.tool_name) : null;
  if (!match) return;
  const [toolId, serverName, toolName] = match as unknown as [string, string, string];
  if (serverName === idPart(hostServerName)) return;
  const callId = [request.tool_use_id, input.tool_use_id].find(value => typeof value === 'string' && value) as string | undefined;
  return { callId: callId ?? toolId, toolId, serverName, toolName, input: record(input.tool_input) };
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

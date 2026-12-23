/** @module claude-stream-frames
 * Pure frame helpers for Claude's stream-json output: task bookkeeping, artifact-echo
 * dedup, system/user frame handlers. Leaf module: `claude-stream-handler.ts` (the stateful
 * handler) and `claude-stream.ts` (the public entry) both import it, so neither imports the other
 * at runtime. `ClaudeStreamEvent` stays in `claude-stream.ts` and is imported here as a type only.
 */
import { readDelegatedResult } from '@jini-ai/protocol';
import type { ClaudeStreamEvent } from './claude-stream.js';
import type { ToolResultImage } from './json-event-stream-shared.js';

export type EventSink = (event: ClaudeStreamEvent) => void;
/** The first argument that is a string (possibly empty), or `undefined` when none is. */
function firstString(...values: unknown[]): string | undefined {
  return values.find((value): value is string => typeof value === 'string');
}
export type BlockState = {
  type?: unknown;
  name?: unknown;
  id?: unknown;
  input: string;
  inputValue?: unknown;
};
export type RuntimeTask = {
  id: string;
  content: string;
  status: 'pending' | 'in_progress' | 'completed' | 'stopped';
  activeForm?: string;
};

// Mutable counter backing `runtimeTaskIdFromCreate`'s auto-generated ids.
// A plain object (rather than a bare number) so it can be threaded through
// exported functions by reference and still observe each other's bumps.
export type RuntimeTaskIdCounter = { next: number };

// Tool-use IDs are checked by the stream boundary before this registry is updated.
export interface TaskRegistry {
  tasks: Map<string, RuntimeTask>;
  counter: RuntimeTaskIdCounter;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

const WRITE_TOOL_NAMES: ReadonlySet<string> = new Set(['Write', 'Edit', 'write_file', 'replace']);

export function toolInputPath({ input }: { input: Record<string, unknown> }, _optional: Record<string, never> = {}): string {
  if (typeof input.file_path === 'string') return input.file_path;
  if (typeof input.path === 'string') return input.path;
  return '';
}

// Runtime-task status aliases the Claude Code wire format has used across
// versions, normalized to the four statuses the UI understands.
const TASK_STATUS_ALIASES: Readonly<Record<string, RuntimeTask['status']>> = {
  completed: 'completed',
  in_progress: 'in_progress',
  stopped: 'stopped',
  complete: 'completed',
  done: 'completed',
  doing: 'in_progress',
  active: 'in_progress',
  failed: 'stopped',
  canceled: 'stopped',
  cancelled: 'stopped',
};

export function normalizeTaskStatus({ value }: { value: unknown }, _optional: Record<string, never> = {}): RuntimeTask['status'] {
  if (typeof value !== 'string') return 'pending';
  return Object.hasOwn(TASK_STATUS_ALIASES, value) ? TASK_STATUS_ALIASES[value]! : 'pending';
}

export function runtimeTaskIdFromCreate({ input, counter }: {
  input: Record<string, unknown>;
  counter: RuntimeTaskIdCounter;
}, _optional: Record<string, never> = {}): string {
  if (typeof input.taskId === 'string' && input.taskId) {
    const numericId = Number(input.taskId);
    if (Number.isSafeInteger(numericId) && numericId >= counter.next) {
      counter.next = numericId + 1;
    }
    return input.taskId;
  }
  // Explicit numeric IDs advance the counter above themselves; generated IDs only increase.
  // No collision loop is needed (coverage-driven refactor; see archived provenance ledger).
  const id = String(counter.next);
  counter.next += 1;
  return id;
}

export function applyTaskCreate({ input, tasks, counter }: {
  input: Record<string, unknown>;
  tasks: Map<string, RuntimeTask>;
  counter: RuntimeTaskIdCounter;
}, _optional: Record<string, never> = {}): boolean {
  const content = firstString(input.subject, input.description) ?? '';
  if (!content) return false;
  const id = runtimeTaskIdFromCreate({ input, counter });
  const activeForm = typeof input.activeForm === 'string' ? input.activeForm : undefined;
  tasks.set(id, {
    id,
    content,
    status: normalizeTaskStatus({ value: input.status }),
    ...(activeForm ? { activeForm } : {}),
  });
  return true;
}

export function applyTaskUpdate({ input, tasks }: {
  input: Record<string, unknown>;
  tasks: Map<string, RuntimeTask>;
}, _optional: Record<string, never> = {}): boolean {
  if (typeof input.taskId !== 'string') return false;
  const existing = tasks.get(input.taskId);
  if (!existing) return false;
  const content = firstString(input.subject, input.description) ?? existing.content;
  const activeForm = typeof input.activeForm === 'string' ? input.activeForm : existing.activeForm;
  tasks.set(input.taskId, {
    ...existing,
    content,
    status: normalizeTaskStatus({ value: input.status }),
    ...(activeForm ? { activeForm } : {}),
  });
  return true;
}

export function emitCanonicalTaskSnapshot({ toolUseId, name, input, registry, onEvent }: {
  toolUseId: unknown;
  name: unknown;
  input: unknown;
  registry: TaskRegistry;
  onEvent: EventSink;
}, _optional: Record<string, never> = {}): boolean {
  if (typeof toolUseId !== 'string' || typeof name !== 'string' || !isRecord(input)) return false;
  const applied = name === 'TaskCreate'
    ? applyTaskCreate({ input, tasks: registry.tasks, counter: registry.counter })
    : name === 'TaskUpdate' && applyTaskUpdate({ input, tasks: registry.tasks });
  if (!applied) return false;
  // Coverage-driven refactor (2026-07-18, no behavior change): the
  // original OD source guarded this emission with
  // `if (!changed || runtimeTasks.size === 0) return false;`. Tracing
  // every path into this point shows both conditions are unreachable —
  // the `TaskCreate` and `TaskUpdate` branches above only fall through
  // to here after an unconditional `runtimeTasks.set(...)` (so `size`
  // can never be 0), and every early-return path above returns before
  // reaching here (so the "changed" flag those returns guarded was
  // always true here). Removed the dead double-guard per the coverage
  // skill's Phase 6.5 "dead branch" classification rather than fake a
  // test for an unreachable condition; see archived provenance ledger.
  onEvent({
    type: 'tool_use',
    id: `${toolUseId}:todo-task`,
    name: 'TodoWrite',
    input: {
      todos: Array.from(registry.tasks.values()).map(({ content, status, activeForm }) => ({
        content,
        status,
        ...(activeForm ? { activeForm } : {}),
      })),
    },
  });
  return true;
}

export function isFileWriteToolUse({ name, input }: { name: unknown; input: unknown }, _optional: Record<string, never> = {}): boolean {
  if (typeof name !== 'string' || !isRecord(input)) return false;
  if (!WRITE_TOOL_NAMES.has(name)) return false;
  if (/\.(html|htm|css|js|jsx|ts|tsx|md)$/iu.test(toolInputPath({ input }))) return true;
  return typeof input.content === 'string' || typeof input.new_string === 'string';
}

// The sole caller first checks isFileWriteToolUse, which guarantees record input.
export function fileWriteContent({ input }: { input: unknown }, _optional: Record<string, never> = {}): string | null {
  const record = input as Record<string, unknown>;
  if (typeof record.content === 'string') return record.content;
  if (typeof record.new_string === 'string') return record.new_string;
  return null;
}

export function artifactOpenCandidateLength({ text, openTag }: { text: string; openTag: string }, _optional: Record<string, never> = {}): number {
  const max = Math.min(openTag.length - 1, text.length);
  for (let len = max; len > 0; len -= 1) {
    if (openTag.startsWith(text.slice(-len))) return len;
  }
  return 0;
}

export function normalizeArtifactEchoContent({ value }: { value: string }, _optional: Record<string, never> = {}): string {
  const normalized = value
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n');
  return trimEchoPadding(normalized);
}

/** Length of the padding token (whitespace, or a literal `\r`/`\n` escape) starting at `index`; 0 if none. */
function echoPaddingAt({ text, index }: { text: string; index: number }): number {
  if (/\s/.test(text.charAt(index))) return 1;
  return text.startsWith('\\r', index) || text.startsWith('\\n', index) ? 2 : 0;
}

/** Length of the padding token ending just before `end`; 0 if none. */
function echoPaddingBefore({ text, end }: { text: string; end: number }): number {
  if (end > 0 && /\s/.test(text.charAt(end - 1))) return 1;
  return end > 1 && echoPaddingAt({ text, index: end - 2 }) === 2 ? 2 : 0;
}

/** Strips leading and trailing runs of whitespace and literal `\r`/`\n` escapes. Same result as
 *  `text.replace(/^(?:\s|\\r|\\n)+|(?:\s|\\r|\\n)+$/g, '')`, without its quadratic backtracking. */
function trimEchoPadding(text: string): string {
  let start = 0;
  for (let step = echoPaddingAt({ text, index: start }); step > 0; step = echoPaddingAt({ text, index: start })) start += step;
  let end = text.length;
  for (let step = echoPaddingBefore({ text, end }); step > 0 && end - step >= start; step = echoPaddingBefore({ text, end })) end -= step;
  return text.slice(start, end);
}

export function isRedundantWrittenArtifact({ candidate, recentWriteContents }: { candidate: string; recentWriteContents: readonly string[] }, _optional: Record<string, never> = {}): boolean {
  const gt = candidate.indexOf('>');
  const close = candidate.lastIndexOf('</artifact>');
  if (gt === -1 || close === -1 || close <= gt) return false;
  const body = normalizeArtifactEchoContent({ value: candidate.slice(gt + 1, close) });
  return recentWriteContents.some((content) => content === body);
}

export function assistantText({ content }: { content: unknown[] }, _optional: Record<string, never> = {}): string {
  const parts: string[] = [];
  for (const block of content) {
    if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join('\n').trim();
}

export function isUnstreamedTextBlock(
  block: Record<string, unknown>,
  { alreadyStreamed }: { alreadyStreamed: boolean },
): block is Record<string, unknown> & { text: string } {
  return !alreadyStreamed && block.type === 'text' && typeof block.text === 'string' && block.text.length > 0;
}

export function isUnstreamedThinkingBlock(
  block: Record<string, unknown>,
  { alreadyStreamed }: { alreadyStreamed: boolean },
): block is Record<string, unknown> & { thinking: string } {
  return (
    !alreadyStreamed && block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.length > 0
  );
}

/** One MCP server's state from an init frame's `mcp_servers`, e.g. `{ name: 'jini', status: 'failed' }`. */
export interface McpServerStatus {
  readonly name: string;
  readonly status: string;
}

/**
 * The init frame's `mcp_servers`, reduced to `{name, status}`, or `undefined` when the frame has no
 * such list. Kept on the event so a host can tell "its bridge did not connect" from "no bridge was
 * configured": Claude Code times a dead MCP server out, reports it `failed` here, and carries on
 * without its tools (the 2026-10-01 desktop incident). Entries without a string name and status are
 * dropped rather than guessed at.
 */
export function initMcpServers({ obj }: { obj: Record<string, unknown> }, _optional: Record<string, never> = {}): McpServerStatus[] | undefined {
  if (!Array.isArray(obj.mcp_servers)) return undefined;
  return obj.mcp_servers.flatMap((server) =>
    isRecord(server) && typeof server.name === 'string' && typeof server.status === 'string'
      ? [{ name: server.name, status: server.status }]
      : [],
  );
}

export function handleSystemMessage({ obj, onEvent }: { obj: Record<string, unknown>; onEvent: EventSink }, _optional: Record<string, never> = {}): void {
  if (obj.subtype === 'init') {
    const mcpServers = initMcpServers({ obj });
    onEvent({
      type: 'status',
      label: 'initializing',
      model: obj.model ?? null,
      sessionId: obj.session_id ?? null,
      ...(mcpServers !== undefined ? { mcpServers } : {}),
    });
    return;
  }
  if (obj.subtype === 'status') {
    onEvent({ type: 'status', label: typeof obj.status === 'string' ? obj.status : 'working' });
  }
}

export function stringifyToolResult({ content }: { content: unknown }, _optional: Record<string, never> = {}): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((c) => (isRecord(c) && c.type === 'text' ? String(c.text) : JSON.stringify(c)))
      .join('\n');
  }
  return JSON.stringify(content);
}

function peerBlockText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content.flatMap(block => isRecord(block) && block.type === 'text' && typeof block.text === 'string'
    ? [block.text] : []).join('\n');
}

function emitPeerMessage({ obj, origin, onEvent }: {
  obj: Record<string, unknown>; origin: Record<string, unknown>; onEvent: EventSink;
}): void {
  // A replay is untrusted text, even when a block resembles a tool result.
  if (typeof obj.uuid !== 'string' || !obj.uuid) return;
  const content = isRecord(obj.message) ? obj.message.content : undefined;
  const text = firstString(origin.body, content) ?? peerBlockText(content);
  const sender = firstString(origin.name, origin.from)?.trim().slice(0, 128) || 'Claude';
  if (text) onEvent({ type: 'peer_message', uuid: obj.uuid, sender, text });
}

/**
 * One image block of a Claude tool result, in the `media` shape: Anthropic's
 * `{type:'image', source:{type:'base64', media_type, data}}` or an MCP `{type:'image', mimeType, data}`.
 * A block missing its type or data is not an image this can show, so it stays in the text.
 */
function toolResultImage(block: unknown): ToolResultImage | undefined {
  if (!isRecord(block) || block.type !== 'image') return undefined;
  if (typeof block.data === 'string' && typeof block.mimeType === 'string') return { type: 'image', mimeType: block.mimeType, data: block.data };
  const source = block.source;
  if (isRecord(source) && source.type === 'base64' && typeof source.data === 'string' && typeof source.media_type === 'string') {
    return { type: 'image', mimeType: source.media_type, data: source.data };
  }
  return undefined;
}

/**
 * Splits a tool result's images out of its content, as Codex's `splitMcpResultImages` does: the
 * text keeps no base64, and the pixels travel once, as `media`, where the daemon can save them to
 * the host's store and chat shows them as pictures.
 */
function splitToolResultImages(content: unknown): { remainder: unknown; media: ToolResultImage[] } {
  if (!Array.isArray(content)) return { remainder: content, media: [] };
  const media: ToolResultImage[] = [];
  const remainder = content.filter((block: unknown) => {
    const image = toolResultImage(block);
    if (image !== undefined) media.push(image);
    return image === undefined;
  });
  return { remainder: media.length === 0 ? content : remainder, media };
}

function emitToolResult({ block, onEvent }: { block: Record<string, unknown>; onEvent: EventSink }): void {
  const delegated = readDelegatedResult({ content: block.content });
  const { remainder, media } = splitToolResultImages(block.content);
  onEvent({
    type: 'tool_result',
    toolUseId: block.tool_use_id,
    content: stringifyToolResult({ content: remainder }),
    ...(media.length > 0 ? { media } : {}),
    // Keep original pixels until the daemon verifies the run, outcome and digest: the
    // correlation reads these untouched blocks, never the split `content`/`media` above.
    ...(delegated ? { delegatedToolUseId: delegated.marker.toolUseId, delegatedResultContent: delegated.content } : {}),
    isError: Boolean(block.is_error),
  });
}

// `user` messages in a stream-json transcript are usually tool_result
// wrappers from prior turns.
export function handleUserMessage({ obj, onEvent }: { obj: Record<string, unknown>; onEvent: EventSink }, _optional: Record<string, never> = {}): void {
  if (isRecord(obj.origin) && obj.origin.kind === 'peer') {
    emitPeerMessage({ obj, origin: obj.origin, onEvent });
    return;
  }
  if (!isRecord(obj.message) || !Array.isArray(obj.message.content)) return;
  for (const block of obj.message.content) {
    if (!isRecord(block) || block.type !== 'tool_result') continue;
    emitToolResult({ block, onEvent });
  }
}

export function applyInputJsonDelta({ state, partialJson, onEvent }: {
  state: BlockState | undefined;
  partialJson: string;
  onEvent: EventSink;
}, _optional: Record<string, never> = {}): void {
  if (!state || state.type !== 'tool_use') return;
  state.input += partialJson;
  if (typeof state.id === 'string' && typeof state.name === 'string') {
    onEvent({
      type: 'tool_input_delta',
      id: state.id,
      name: state.name,
      delta: partialJson,
    });
  }
}

export function emitAssistantErrorIfPresent({ obj, content, onEvent }: {
  obj: Record<string, unknown>;
  content: unknown[];
  onEvent: EventSink;
}, _optional: Record<string, never> = {}): void {
  if (typeof obj.error !== 'string' || !obj.error.trim()) return;
  // The frame's text is also sent as the reply, so it is model output; `obj.error` is not.
  const text = assistantText({ content });
  onEvent({
    type: 'error',
    message: text || obj.error,
    ...(text ? { messageIsOutput: true as const } : {}),
    code: obj.error,
  });
}

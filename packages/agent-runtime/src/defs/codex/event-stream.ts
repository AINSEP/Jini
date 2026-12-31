import { imageReceipt } from './generated-image.js';
import { isNonArrayRecord } from '@jini-ai/core/records';
import type { StartupStage, StartupTrace } from '@jini-ai/core/contracts/runtime';
import { fromThrown } from '@jini-ai/core/redaction';
import { sanitizeUntrustedText } from '@jini-ai/core/text';
import { readDelegatedResult } from '@jini-ai/protocol';
import { boundToolInput, capToolEventText, dispatchFrame, extractErrorMessage, getRecord, nonEmptyString, pickUsage, safeParseJson, splitMcpResultImages, stringifyContent, todoWriteInputFromItems, trimmedNonBlank } from '../../json-event-stream-shared.js';
import type { FrameHandler, JsonObject, ParserState, StreamEventHandler, UsageFields } from '../../json-event-stream-shared.js';

export type CodexStreamState = {
  images?: Set<string>;
  toolUses: Set<string>;
  errorEmitted: boolean;
  threadId?: string;
  /** First `error` line not yet known to be fatal: the turn can still complete after it. */
  unsettledError: string | null;
  /** Agent text already went out in this turn, so the next message needs a paragraph break. */
  hasAgentText: boolean;
  agentTextEndedWithNewline: boolean;
  /** The app-server item the latest delta belonged to; a different id starts a new message. */
  streamingItemId: unknown;
  /** This exec process resumed a thread, so its reported tokens can include earlier replies. */
  resumedThread?: boolean;
};

export function createCodexStreamState({ resumedThread = false }: { resumedThread?: boolean | undefined } = {}): CodexStreamState {
  return { resumedThread, toolUses: new Set<string>(), errorEmitted: false, unsettledError: null, hasAgentText: false, agentTextEndedWithNewline: false, streamingItemId: undefined };
}

function parseJsonObjectsFromContent(value: string): JsonObject[] {
  // The caller requires CONNECTOR_TOOL_NOT_FOUND before parsing. Empty input also reaches the
  // existing [] fallback naturally, so no separate empty-string branch is needed.
  const trimmed = value.trim();
  const direct = getRecord({ value: safeParseJson({ value: trimmed }) });
  if (direct) return [direct];
  const objects: JsonObject[] = [];
  for (const line of trimmed.split(/\r?\n/u)) {
    const parsedLine = getRecord({ value: safeParseJson({ value: line.trim() }) });
    if (parsedLine) objects.push(parsedLine);
  }
  return objects;
}

function isRecordElement(value: unknown): value is JsonObject {
  return isNonArrayRecord({ value });
}

function extractConnectorApiError(value: JsonObject): JsonObject | null {
  const error = getRecord({ value: value.error });
  if (!error) return null;
  if (typeof error.code === 'string') return error;
  const data = getRecord({ value: error.data });
  const wrappedError = getRecord({ value: data?.error });
  if (typeof wrappedError?.code === 'string') return wrappedError;
  return null;
}

function connectorToolSelectionErrorMessage(content: string): string | null {
  if (!content.includes('CONNECTOR_TOOL_NOT_FOUND')) return null;
  const error = parseJsonObjectsFromContent(content)
    .map(extractConnectorApiError)
    .find((parsedError) => parsedError?.code === 'CONNECTOR_TOOL_NOT_FOUND');
  if (!error) return null;
  const details = getRecord({ value: error.details }) ?? {};
  const connectorId = nonEmptyString({ value: details.connectorId });
  const toolName = nonEmptyString({ value: details.toolName }) ?? 'the requested connector tool';
  const target = connectorId
    ? `Connector tool ${toolName} is not allowed for connector ${connectorId}.`
    : `Connector tool ${toolName} is not allowed.`;
  return `${target} Re-list the connector catalog and choose one of the currently allowed read-only tools.`;
}

function isRecoverableCodexReconnect(message: string): boolean {
  return (
    message.startsWith('Reconnecting...') &&
    (
      message.includes('timeout waiting for child process to exit') ||
      message.includes('stream disconnected before completion')
    )
  );
}

function emitCodexTodoList({ item, onEvent }: { item: JsonObject; onEvent: StreamEventHandler }): boolean {
  if (typeof item.id !== 'string' || item.type !== 'todo_list' || !Array.isArray(item.items)) return false;
  const input = todoWriteInputFromItems({ items: item.items });
  if (!input) return false;
  onEvent({ type: 'tool_use', id: item.id, name: 'TodoWrite', input });
  return true;
}

type CodexItem = JsonObject & { id: string };

/** Observe actual wire and output milestones without passing a wire frame to the sink. */
export function codexStartupParser({ trace }: { trace: StartupTrace }, _optional: Record<string, never> = {}): typeof handleCodexEvent {
  const seen = new Set<StartupStage>();
  const mark = (name: StartupStage): void => {
    if (seen.has(name)) return;
    seen.add(name);
    trace({ name, phase: 'point' });
  };
  return ({ obj, onEvent, state }) => {
    const type = getRecord({ value: obj })?.type;
    if (type === 'thread.started') mark('stream.thread-started');
    if (type === 'turn.completed') mark('stream.turn-completed');
    return handleCodexEvent({ obj, state, onEvent: event => {
      if (event.type === 'tool_use') mark('stream.first-tool');
      if (event.type === 'text_delta') mark('stream.first-text');
      onEvent(event);
    } });
  };
}

function hasStringId(item: JsonObject): item is CodexItem {
  return typeof item.id === 'string';
}

/** Marks `key` as emitted in `state.codex.toolUses`; `true` only the first time (Codex repeats frames per call). */
function claimCodexToolUse(state: ParserState, key: string): boolean {
  if (state.codex.toolUses.has(key)) return false;
  state.codex.toolUses.add(key);
  return true;
}

/** Messages are separate paragraphs, including across tool calls: the saved reply is their plain
 *  concatenation, so without a break they read as one glued sentence. */
function emitCodexAgentText(
  { text, startsMessage, onEvent, state }: { text: string; startsMessage: boolean; onEvent: StreamEventHandler; state: ParserState },
): void {
  const separate = startsMessage && state.codex.hasAgentText && !state.codex.agentTextEndedWithNewline && !text.startsWith('\n');
  onEvent({ type: 'text_delta', delta: separate ? `\n\n${text}` : text });
  state.codex.hasAgentText = true;
  state.codex.agentTextEndedWithNewline = text.endsWith('\n');
}

/** Emits a Codex `error` only for the first error of the stream; later ones are dropped.
 * An earlier unsettled error is the first one, so its text wins. */
function emitCodexErrorOnce(message: string, onEvent: StreamEventHandler, state: ParserState, nativeEventType?: 'turn.failed' | 'error'): void {
  if (state.codex.errorEmitted) return;
  state.codex.errorEmitted = true;
  const headline = state.codex.unsettledError ?? message;
  const failure = nativeEventType === undefined ? undefined : fromThrown({ error: {
    message: headline, nativeEventType, nativeThreadId: state.codex.threadId, nativeEventText: message,
  } }, { code: 'AGENT_EXECUTION_FAILED' });
  onEvent({ type: 'error', message: headline, ...(failure === undefined ? {} : { failure }) });
  state.codex.unsettledError = null;
}

/** The stream ended without a completed turn, so an unsettled error is what stopped it. */
export function flushCodexError({ onEvent, state }: { onEvent: StreamEventHandler; state: ParserState }, _options = {}): void {
  if (state.codex.unsettledError !== null) emitCodexErrorOnce(state.codex.unsettledError, onEvent, state, 'error');
}

function codexMcpToolName(item: JsonObject): string {
  const tool = nonEmptyString({ value: item.tool });
  // Preserve the bridge's catalog names; external MCP must never masquerade as Bash/Edit.
  // A Jini call is named `mcp__jini__X` exactly as Claude Code names it: the daemon bridge also
  // reports a direct call as its own `X` row, and @jini-ai/chat folds the pair into one row only
  // when the CLI row carries the MCP prefix (a bare `X` drew every Codex direct call twice).
  const server = typeof item.server === 'string' ? item.server : 'external';
  return `mcp__${server}__${tool ?? 'call'}`;
}

/**
 * Emits the `tool_use` for one `item.type: 'mcp_tool_call'` item, deduped per `item.id` via
 * `state.codex.toolUses` (the same dedup `command_execution`'s two call sites — `item.started` and
 * `item.completed` — already rely on, since Codex reports both frames for one call).
 *
 * `item.tool` — the literal MCP tool name Codex called (`search_tools`, `describe_tool`,
 * `execute_delegated_tool`) — is used verbatim (behind the `mcp__jini__` prefix, see
 * {@link codexMcpToolName}) as the emitted `name`, never unwrapped to the
 * delegated `toolId` inside `item.arguments`: `@jini-ai/chat`'s `ToolCard`/`DelegatedToolCard`
 * already recover that id from `{toolId, input}` for `execute_delegated_tool` specifically (see that
 * component's own doc), so duplicating the unwrap here would be a second, driftable copy of the same
 * decision.
 *
 * @param item - The `item.started`/`item.completed` payload's `item` object.
 * @param onEvent - Sink for the emitted `tool_use`.
 * @param state - Parser state; only `codexToolUses` is read/written.
 * @returns `true` iff this item is an `mcp_tool_call` with a usable id (whether or not a `tool_use`
 * was newly emitted vs. already deduped) — this is what `handleCodexEvent`'s `item.started` branch
 * uses to decide the frame was handled.
 * @complexity O(1).
 * @overallScore 100
 */
function emitCodexMcpToolUse(item: JsonObject, onEvent: StreamEventHandler, state: ParserState): boolean {
  if (item.type !== 'mcp_tool_call' || !hasStringId(item)) return false;
  if (claimCodexToolUse(state, item.id)) {
    onEvent({
      type: 'tool_use',
      id: item.id,
      name: codexMcpToolName(item),
      // Codex sent the full arguments to the tool already; this is the run log's copy.
      input: boundToolInput({ value: item.arguments ?? {} }),
    });
  }
  return true;
}

function emitCodexBashToolUse(item: CodexItem, onEvent: StreamEventHandler, state: ParserState): void {
  if (!claimCodexToolUse(state, item.id)) return;
  onEvent({
    type: 'tool_use',
    id: item.id,
    name: 'Bash',
    input: {
      command: typeof item.command === 'string' ? item.command : '',
    },
  });
}

function childThreadStates(item: CodexItem): { threadId: string; status?: string }[] {
  const receivers = Array.isArray(item.receiver_thread_ids) ? item.receiver_thread_ids.slice(0, 32) : [];
  const states = getRecord({ value: item.agents_states });
  return receivers.flatMap(threadId => {
    if (typeof threadId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,95}$/i.test(threadId)) return [];
    const status = getRecord({ value: states?.[threadId] })?.status;
    return [{ threadId, ...(typeof status === 'string' && /^[a-z_]{1,24}$/.test(status) ? { status } : {}) }];
  });
}

function childFailure(item: CodexItem, children: readonly { threadId: string; status?: string }[]): string | undefined {
  const failed = children.find(child => child.status === 'errored');
  if (!failed) return undefined;
  const state = getRecord({ value: getRecord({ value: item.agents_states })?.[failed.threadId] });
  return fromThrown({ error: { nativeEventText: state?.message } }).nativeEventText;
}

function emitCodexCollabToolCall(item: CodexItem, completed: boolean, onEvent: StreamEventHandler, state: ParserState): boolean {
  if (claimCodexToolUse(state, item.id)) {
    onEvent({ type: 'tool_use', id: item.id,
      name: typeof item.tool === 'string' ? item.tool : 'collab_tool_call', input: {} });
  }
  if (completed && claimCodexToolUse(state, `${item.id}:completed`)) {
    const childThreads = childThreadStates(item);
    const errorMessage = childFailure(item, childThreads);
    onEvent({ type: 'tool_result', toolUseId: item.id,
      content: 'Native agent action completed.', isError: item.status === 'failed' || childThreads.some(child => child.status === 'errored'),
      ...(childThreads.length > 0 ? { childThreads } : {}),
      ...(errorMessage === undefined ? {} : { errorMessage }) });
  }
  return true;
}

function emitCodexWebSearch(item: CodexItem, completed: boolean, onEvent: StreamEventHandler, state: ParserState): boolean {
  if (claimCodexToolUse(state, item.id)) {
    onEvent({ type: 'tool_use', id: item.id, name: 'WebSearch',
      input: typeof item.query === 'string' ? { query: item.query } : {} });
  }
  // Codex may emit only a completion frame for a native search.
  if (completed && claimCodexToolUse(state, `${item.id}:completed`)) {
    onEvent({ type: 'tool_result', toolUseId: item.id, content: 'Web search reported by Codex.', isError: item.status === 'failed' });
  }
  return true;
}

function handleCodexItemStarted(item: JsonObject, onEvent: StreamEventHandler, state: ParserState): boolean {
  if (emitCodexTodoList({ item, onEvent })) return true;
  if (item.type === 'command_execution' && hasStringId(item)) {
    emitCodexBashToolUse(item, onEvent, state);
    return true;
  }
  if (item.type !== 'mcp_tool_call') return false;
  return emitCodexMcpToolUse(item, onEvent, state);
}

function completeCodexFileChange({ item, onEvent, state }: { item: CodexItem; onEvent: StreamEventHandler; state: ParserState }): boolean {
  // Codex reports direct patches as file_change, rather than command_execution. Surface paths
  // through the SAME native-tool event channel so audit sees edits without persisting patches.
  if (!claimCodexToolUse(state, item.id)) return true;
  const changes = Array.isArray(item.changes) ? item.changes : [];
  onEvent({ type: 'tool_use', id: item.id, name: 'apply_patch',
    input: { paths: changes.filter(isRecordElement).map(change => change.path).filter(path => typeof path === 'string') } });
  onEvent({ type: 'tool_result', toolUseId: item.id, content: 'File change reported by Codex.', isError: item.status === 'failed' });
  return true;
}

function completeCodexCommand(item: CodexItem, onEvent: StreamEventHandler, state: ParserState): boolean {
  emitCodexBashToolUse(item, onEvent, state);
  const content = stringifyContent({ value: item.aggregated_output ?? '' });
  const exitCode = typeof item.exit_code === 'number' ? item.exit_code : undefined;
  const isError = exitCode === undefined ? item.status === 'failed' : exitCode !== 0;
  // The exit status is diagnostic evidence. The command's stdout remains captured output only.
  const errorMessage = exitCode === undefined ? 'Codex reported a command failure' : `Command exited with status ${exitCode}`;
  onEvent({
    type: 'tool_result',
    toolUseId: item.id,
    content,
    isError,
    ...(isError ? { errorMessage } : {}),
  });
  const connectorToolError = connectorToolSelectionErrorMessage(content);
  if (connectorToolError) emitCodexErrorOnce(connectorToolError, onEvent, state);
  return true;
}

/**
 * Select a failed MCP call's diagnostic without exposing arguments or result metadata.
 * Codex 0.161.0's exec mapper carries result content/structured_content independently of error:
 * https://github.com/openai/codex/blob/rust-v0.161.0/codex-rs/exec/src/event_processor_with_jsonl_output.rs#L195
 * @returns Sanitized error text, or the generic failure when no diagnostic is present.
 * @complexity O(n) time/space for n diagnostic characters, including the shared sanitizer pass.
 */
function codexMcpFailureContent({ item }: { item: CodexItem }, _options = {}): string {
  const error = trimmedNonBlank({ value: extractErrorMessage({ value: item.error, fallback: '' }) });
  const result = getRecord({ value: item.result }) ?? {};
  const blocks = Array.isArray(result.content) ? result.content : [];
  // Keep text verbatim until sanitizing so JSON error envelopes retain codes and recovery hints.
  const text = blocks.filter(isRecordElement)
    .filter(block => block.type === 'text')
    .map(block => trimmedNonBlank({ value: block.text }))
    .filter(Boolean)
    .join('\n');
  const structuredText = extractErrorMessage({ value: result.structured_content, fallback: '' });
  const diagnostic = error || text || trimmedNonBlank({ value: structuredText }) || 'MCP tool call failed';
  return sanitizeUntrustedText({ text: diagnostic });
}

function completeCodexMcpToolCall(item: CodexItem, onEvent: StreamEventHandler, state: ParserState): boolean {
  // `item.started` normally already emitted the matching `tool_use` (see
  // `emitCodexMcpToolUse`); this call is a no-op then, and only actually emits one for a
  // call whose `item.started` frame this parser never saw (a truncated/mid-stream feed —
  // the same fallback shape `command_execution`'s own `item.completed` branch above uses).
  emitCodexMcpToolUse(item, onEvent, state);
  // A call Codex's own approval gate denies before ever reaching the target MCP server
  // reports back exactly this shape — `status: 'failed'`, `result: null`, an `error` object
  // — which is otherwise indistinguishable from "never happened" downstream: no
  // `tool_use`/`tool_result` pair means no audit row, no error card, nothing an operator or
  // the model itself can ground a claim on. `isError` on `status !== 'completed'` (not a
  // truthiness check on `item.error`) matches every other status branch in this file and
  // stays correct even for a hypothetical future status this union does not name yet.
  const isError = item.status !== 'completed';
  // A screenshot comes back as an MCP image block. Moved to `media`, it is stored once and shown as
  // an image; left in, it was a base64 string inside `content`. The text that remains is capped:
  // Codex already gave the model the whole result, so this copy is for people reading the run.
  const { remainder, media } = isError ? { remainder: undefined, media: [] } : splitMcpResultImages({ value: item.result });
  const content = capToolEventText({ text: isError ? codexMcpFailureContent({ item }) : stringifyContent({ value: remainder }) });
  // A Jini delegated call's result reaches Codex with a leading marker (host opt-in, see
  // `@jini-ai/protocol`'s delegated-result). Passing it on lets the daemon replace this echo with a
  // note once it has verified the bridge already saved the same result, as it does for Claude.
  const delegated = isError ? undefined : readDelegatedResult({ content: getRecord({ value: item.result })?.content });
  // Only Codex's own `error` field: the result's text blocks and `structured_content` are output.
  const errorMessage = isError ? trimmedNonBlank({ value: extractErrorMessage({ value: item.error, fallback: '' }) }) : '';
  onEvent({ type: 'tool_result', toolUseId: item.id, content, isError, ...(media.length > 0 ? { media } : {}),
    ...(errorMessage ? { errorMessage: capToolEventText({ text: sanitizeUntrustedText({ text: errorMessage }) }) } : {}),
    ...(delegated ? { delegatedToolUseId: delegated.marker.toolUseId, delegatedResultContent: delegated.content } : {}) });
  return true;
}

function emitCodexAgentMessage(item: JsonObject, onEvent: StreamEventHandler, state: ParserState): boolean {
  const text = item.type === 'agent_message' ? nonEmptyString({ value: item.text }) : null;
  if (!text) return false;
  emitCodexAgentText({ text, startsMessage: true, onEvent, state });
  return true;
}

function handleCodexItemCompleted(item: JsonObject, onEvent: StreamEventHandler, state: ParserState): boolean {
  if (item.type === 'file_change' && hasStringId(item)) return completeCodexFileChange({ item, onEvent, state });
  if (emitCodexTodoList({ item, onEvent })) return true;
  if (item.type === 'command_execution' && hasStringId(item)) return completeCodexCommand(item, onEvent, state);
  if (item.type === 'mcp_tool_call' && hasStringId(item)) return completeCodexMcpToolCall(item, onEvent, state);
  return emitCodexAgentMessage(item, onEvent, state);
}

/**
 * Wraps a per-frame item handler with the checks every `item.*` frame shares: a record `item`, and
 * native `collab_tool_call` items, which report the same way on started/updated/completed.
 */
function codexItemFrame(
  handleItem: (item: JsonObject, onEvent: StreamEventHandler, state: ParserState) => boolean,
): FrameHandler {
  return (obj, onEvent, state) => {
    const item = getRecord({ value: obj.item });
    if (!item) return false;
    if (item.type === 'image_generation' || item.type === 'image_generation_call') {
      const receipt = obj.type === 'item.completed' && imageReceipt(item);
      const seen = state.codex.images ??= new Set();
      if (receipt && !seen.has(receipt.id)) {
        seen.add(receipt.id);
        onEvent(receipt);
      }
      return true;
    }
    if (item.type === 'collab_tool_call' && hasStringId(item)) {
      return emitCodexCollabToolCall(item, obj.type === 'item.completed', onEvent, state);
    }
    // Web search has the same identity on both start and completion.
    if (item.type === 'web_search' && hasStringId(item)) {
      return emitCodexWebSearch(item, obj.type === 'item.completed', onEvent, state);
    }
    return handleItem(item, onEvent, state);
  };
}

function handleCodexError(obj: JsonObject, onEvent: StreamEventHandler, state: ParserState): boolean {
  const message = extractErrorMessage({ value: obj.message ?? obj.error, fallback: 'Codex error' });
  // Reconnecting events are recoverable — treat as status warning, not fatal
  if (isRecoverableCodexReconnect(message)) {
    onEvent({ type: 'status', label: message });
    return true;
  }
  // Codex also reports errors the turn survives, such as a helper agent that could not start a
  // tool server. Hosts end the run on `error`, so wait for `turn.failed`, or the end of the stream.
  if (!state.codex.errorEmitted) state.codex.unsettledError ??= message;
  return true;
}

function handleCodexTurnFailed(obj: JsonObject, onEvent: StreamEventHandler, state: ParserState): boolean {
  emitCodexErrorOnce(extractErrorMessage({ value: obj.error ?? obj.message, fallback: 'Codex turn failed' }), onEvent, state, 'turn.failed');
  return true;
}

function handleCodexThreadStarted(obj: JsonObject, onEvent: StreamEventHandler, state: ParserState): boolean {
  // `thread_id` is Codex's own session handle, surfaced on the same
  // `sessionId` status channel claude uses (claude-stream.ts). It serves two
  // consumers: (1) the daemon persists it to `agent_sessions` and replays it
  // as `exec resume <thread_id>` on the next turn (capture-style resume), and
  // (2) it identifies this run's rollout file
  // (`$CODEX_HOME/sessions/**/rollout-*-<thread_id>.jsonl`), the only place
  // codex records per-call usage, which run_finished reads to recover the
  // turn's first-call cache hit (codex's stream usage is cumulative only).
  // Codex emits this both for a fresh `exec` and for `exec resume` (echoing
  // the resumed id), so it is a stable capture point either way.
  const sessionId = nonEmptyString({ value: obj.thread_id });
  if (sessionId !== null) state.codex.threadId = sessionId;
  onEvent({ type: 'status', label: 'initializing', sessionId });
  return true;
}

function handleCodexTurnStarted(_obj: JsonObject, onEvent: StreamEventHandler, state: ParserState): boolean {
  state.codex.hasAgentText = false;
  state.codex.agentTextEndedWithNewline = false;
  state.codex.streamingItemId = undefined;
  onEvent({ type: 'status', label: 'thinking' });
  return true;
}

const CODEX_USAGE_FIELDS: UsageFields = [
  ['input_tokens', 'input_tokens'],
  ['output_tokens', 'output_tokens'],
  ['reasoning_output_tokens', 'thought_tokens'],
  ['cached_input_tokens', 'cached_read_tokens'],
  ['total_tokens', 'total_tokens'],
];

function handleCodexTurnCompleted(obj: JsonObject, onEvent: StreamEventHandler, state: ParserState): boolean {
  if (state.codex.unsettledError !== null) {
    // The turn finished anyway. Keep the text in the run record without failing the answer.
    onEvent({ type: 'status', label: state.codex.unsettledError });
    state.codex.unsettledError = null;
  }
  const usage = getRecord({ value: obj.usage });
  if (!usage) return false;
  // `codex exec` reports the thread's total: up to 0.177 directly, from 0.178 as a sum that starts
  // at zero in each process. Both restore earlier replies on resume, and the stream carries no
  // starting point to subtract, so the event is marked instead of guessed at.
  // Only a live chat frame carries the last call's input; `codex exec` does not report it.
  // Both counts add up every model call of the turn.
  const lastCall = obj.last_call_input_tokens;
  onEvent({ type: 'usage', usage: pickUsage({ source: usage, fields: CODEX_USAGE_FIELDS }), inputSumsModelCalls: true,
    ...(typeof lastCall === 'number' ? { lastCallInputTokens: lastCall } : {}),
    ...(state.codex.resumedThread ? { includesEarlierTurns: true } : {}) });
  return true;
}

function handleCodexAppServerDelta(obj: JsonObject, onEvent: StreamEventHandler, state: ParserState): boolean {
  if (typeof obj.delta !== 'string') return false;
  const startsMessage = obj.itemId !== state.codex.streamingItemId;
  state.codex.streamingItemId = obj.itemId;
  emitCodexAgentText({ text: obj.delta, startsMessage, onEvent, state });
  return true;
}

const CODEX_FRAME_HANDLERS: ReadonlyMap<unknown, FrameHandler> = new Map<unknown, FrameHandler>([
  ['error', handleCodexError],
  ['turn.failed', handleCodexTurnFailed],
  ['thread.started', handleCodexThreadStarted],
  ['turn.started', handleCodexTurnStarted],
  ['agent_message.delta', handleCodexAppServerDelta],
  ['item.started', codexItemFrame(handleCodexItemStarted)],
  // An update is a still-running item: the same tool_use claim as `item.started` (deduped), never a
  // result. Falling through to `raw` would keep the whole frame, arguments included, as an
  // unrecognized line once per progress update.
  ['item.updated', codexItemFrame(handleCodexItemStarted)],
  ['item.completed', codexItemFrame(handleCodexItemCompleted)],
  ['turn.completed', handleCodexTurnCompleted],
]);

export function handleCodexEvent(
  { obj: value, onEvent, state }: { obj: unknown; onEvent: StreamEventHandler; state: ParserState },
  _optional: Record<string, never> = {},
): boolean {
  const obj = getRecord({ value });
  if (!obj) return false;
  return dispatchFrame({ handlers: CODEX_FRAME_HANDLERS, obj, onEvent, state });
}


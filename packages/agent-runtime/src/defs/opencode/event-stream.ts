import { redactSecrets } from '@jini-ai/core/redaction';
import { readDelegatedResult } from '@jini-ai/protocol';
import { dispatchFrame, extractErrorMessage, getRecord, nonEmptyString, pickUsage, safeParseJson, stringifyContent } from '../../json-event-stream-shared.js';
import type { StartupTrace } from '@jini-ai/core/contracts/runtime';
import type { FrameHandler, JsonObject, ParserState, StreamEventHandler, Usage, UsageFields } from '../../json-event-stream-shared.js';

export type OpenCodeStreamState = { sessionId?: string | undefined; providerError?: string | undefined; toolUses: Set<string>; toolErrors: Set<string> };
export function createOpenCodeStreamState(): OpenCodeStreamState {
  return { toolUses: new Set<string>(), toolErrors: new Set<string>() };
}

// Error terminals can carry provider text, nested detail and a stale output; callers only get
// this fixed sentence. Success receipts intentionally keep re-emitting (pinned by tests), so
// exactly-once is scoped to failed calls via the session+call identity key.
const OPENCODE_FAILED_TOOL_COPY = 'OpenCode reported that this tool call failed.';

export function emitOpenCodeModelReceipt(obj: JsonObject, onEvent: StreamEventHandler): void {
  const properties = obj.properties as { info?: { role?: string; modelID?: string; providerID?: string } } | undefined;
  const info = obj.type === 'message.updated' ? properties?.info : undefined;
  if (info?.role === 'assistant' && typeof info.modelID === 'string') {
    onEvent({ type: 'status', label: 'model', model: info.providerID ? `${info.providerID}/${info.modelID}` : info.modelID });
  }
}

const OPENCODE_USAGE_FIELDS: UsageFields = [
  ['input', 'input_tokens'],
  ['output', 'output_tokens'],
  ['reasoning', 'thought_tokens'],
  ['total', 'total_tokens'],
];
const OPENCODE_CACHE_USAGE_FIELDS: UsageFields = [
  ['read', 'cached_read_tokens'],
  ['write', 'cached_write_tokens'],
];

function formatOpenCodeUsage(value: unknown): Usage | null {
  const tokens = getRecord({ value });
  if (!tokens) return null;
  const usage = pickUsage({ source: tokens, fields: OPENCODE_USAGE_FIELDS });
  const cache = getRecord({ value: tokens.cache });
  if (cache) Object.assign(usage, pickUsage({ source: cache, fields: OPENCODE_CACHE_USAGE_FIELDS }));
  return Object.keys(usage).length > 0 ? usage : null;
}

function openCodePart(obj: JsonObject): JsonObject {
  return getRecord({ value: obj.part }) ?? {};
}

function handleOpenCodeStepStart(obj: JsonObject, onEvent: StreamEventHandler): boolean {
  // `sessionID` is OpenCode's own session handle (capture-style resume).
  // Surface it on the step-start status so the daemon can persist it to
  // `agent_sessions` and replay it as `run -s <id>` next turn. OpenCode
  // stamps it on every stream event; step_start is the turn opener, so a
  // create turn always exposes it here.
  onEvent({ type: 'status', label: 'running', sessionId: nonEmptyString({ value: obj.sessionID }) });
  return true;
}

function handleOpenCodeText(obj: JsonObject, onEvent: StreamEventHandler): boolean {
  const text = nonEmptyString({ value: openCodePart(obj).text });
  if (!text) return false;
  onEvent({ type: 'text_delta', delta: text });
  return true;
}

/**
 * Emits the tool_result for a terminal tool state. A completed call carries its output; a failed
 * call gets the fixed failure copy once per session:call key, because OpenCode repeats the error
 * frame and its raw text may hold provider internals.
 */
function emitOpenCodeToolOutcome(required: {
  statePart: JsonObject;
  callId: string;
  key: string;
  onEvent: StreamEventHandler;
  state: ParserState;
}): void {
  const { statePart, callId, key, onEvent, state } = required;
  if (statePart.status === 'completed') {
    onEvent({
      type: 'tool_result',
      toolUseId: callId,
      content: stringifyContent({ value: statePart.output }),
      isError: false,
    });
    return;
  }
  if (statePart.status !== 'error' || state.opencode.toolErrors.has(key)) return;
  state.opencode.toolErrors.add(key);
  onEvent({ type: 'tool_result', toolUseId: callId, content: OPENCODE_FAILED_TOOL_COPY, isError: true });
}

type OpenCodeCall = { callId: string; blockSeparator: '\n' | '\n\n' };

/**
 * The tool call's id, with how that release joins an MCP result's text blocks into `state.output`.
 * 1.x frames carry `callID` (their `id` is the message part's own id) and join with two newlines.
 * 2.x `run --format json` frames carry no `callID`: `id` is the call id, `partID` the part's, and
 * blocks are joined with one newline.
 */
function openCodeCall(part: JsonObject): OpenCodeCall | undefined {
  if (typeof part.callID === 'string') return { callId: part.callID, blockSeparator: '\n\n' };
  return typeof part.id === 'string' ? { callId: part.id, blockSeparator: '\n' } : undefined;
}

function bridgeResultCandidate(name: string, statePart: JsonObject, blockSeparator: OpenCodeCall['blockSeparator']) {
  // OpenCode 1.17.10 renders MCP text blocks joined by two newlines.
  // Reconstruct the single-text result only. The daemon matches it against the saved bridge receipt.
  // The leading marker is one line of JSON, so the first separator ends it.
  if (!name.startsWith('jini_') || statePart.status !== 'completed' || typeof statePart.output !== 'string') return {};
  const separator = statePart.output.indexOf(blockSeparator);
  if (separator < 0) return {};
  const receipt = readDelegatedResult({ content: [
    { type: 'text', text: statePart.output.slice(0, separator) },
    { type: 'text', text: statePart.output.slice(separator + blockSeparator.length) },
  ] });
  return receipt ? {
    delegatedToolUseId: receipt.marker.toolUseId, delegatedResultContent: receipt.content,
  } : {};
}

function handleOpenCodeToolUse(obj: JsonObject, onEvent: StreamEventHandler, state: ParserState): boolean {
  const part = openCodePart(obj);
  const call = openCodeCall(part);
  if (typeof part.tool !== 'string' || !call) return false;
  const statePart = getRecord({ value: part.state }) ?? {};
  const key = `${obj.sessionID || 'session'}:${call.callId}`;
  if (!state.opencode.toolUses.has(key)) {
    state.opencode.toolUses.add(key);
    onEvent({
      type: 'tool_use',
      id: call.callId,
      name: part.tool,
      input: safeParseJson({ value: statePart.input }) ?? statePart.input ?? null,
      ...bridgeResultCandidate(part.tool, statePart, call.blockSeparator),
    });
  }
  emitOpenCodeToolOutcome({ statePart, callId: call.callId, key, onEvent, state });
  return true;
}

function handleOpenCodeStepFinish(obj: JsonObject, onEvent: StreamEventHandler): boolean {
  const part = openCodePart(obj);
  const usage = formatOpenCodeUsage(part.tokens);
  if (usage) {
    // A zero from this stream alone cannot distinguish absent pricing from a free step.
    const cost = part.cost;
    const costUsd = typeof cost === 'number' && Number.isFinite(cost) && cost > 0 ? cost : undefined;
    onEvent({ type: 'usage', usage, ...(costUsd === undefined ? {} : { costUsd }) });
  }
  return true;
}

function handleOpenCodeError(obj: JsonObject, onEvent: StreamEventHandler, { opencode }: ParserState): boolean {
  // OpenCode emits structured error frames on stdout (e.g. provider auth
  // failures, network errors, schema mismatches) and still exits 0. Surface
  // them as proper `error` events so server.ts's `sendAgentEvent` wrapper
  // can flip the run to `failed` and forward a visible SSE error to the
  // chat UI. Previously we downgraded these to `type:'raw'`, which is not
  // rendered as an assistant message — the run looked like a fast clean
  // success while the user actually got nothing back. See issue #691.
  //
  // Shape mirrors the qoder-stream contract (`{type, message, raw}`) so
  // the daemon's existing error-handling path recognises it without
  // further wiring.
  const reason = providerReason(obj);
  const disconnected = /stream (?:was )?(?:disconnected|dropped|closed unexpectedly|terminated prematurely)|StreamDisconnectedError/i.test(reason);
  const fallback = reason || opencode.providerError || 'OpenCode error';
  const message = disconnected && opencode.providerError ? [reason, opencode.providerError].join(' — ')
    : fallback;
  onEvent({ type: 'error', message, ...(disconnected ? { code: 'STREAM_DISCONNECTED' } : {}),
    raw: redactSecrets({ input: stringifyContent({ value: obj }) }) });
  return true;
}

function providerReason(obj: JsonObject): string {
  const input = extractErrorMessage({ value: obj.error ?? obj.message, fallback: '' });
  return redactSecrets({ input }).slice(0, 1200);
}

function handleOpenCodeRetry(obj: JsonObject, onEvent: StreamEventHandler, { opencode }: ParserState): boolean {
  const attempt = obj.attempt;
  // The upstream error can contain provider details. Retry is progress, so retain only the attempt count.
  // Retries now also show the latest redacted, length-limited reason so the reader can
  // tell why progress paused even when the next attempt omits the explanation.
  const progress = typeof attempt === 'number' && Number.isSafeInteger(attempt) && attempt > 0
    ? `Attempt ${attempt}`
    : undefined;
  opencode.providerError = providerReason(obj) || opencode.providerError;
  const detail = [progress, opencode.providerError].filter(Boolean).join(' — ');
  onEvent({ type: 'status', label: 'Retrying', sessionId: opencode.sessionId, ...(detail ? { detail } : {}) });
  return true;
}

function handleOpenCodeBackgroundWait(obj: JsonObject, onEvent: StreamEventHandler): boolean {
  // Job titles originate in the upstream process and can contain task text. The count is enough for progress.
  const detail = Array.isArray(obj.jobs) ? `${obj.jobs.length} pending` : undefined;
  onEvent({ type: 'status', label: 'Waiting for background work', ...(detail === undefined ? {} : { detail }) });
  return true;
}

const OPENCODE_FRAME_HANDLERS: ReadonlyMap<unknown, FrameHandler> = new Map<unknown, FrameHandler>([
  ['step_start', handleOpenCodeStepStart],
  ['text', handleOpenCodeText],
  ['tool_use', handleOpenCodeToolUse],
  ['step_finish', handleOpenCodeStepFinish],
  ['error', handleOpenCodeError],
  ['retry', handleOpenCodeRetry],
  ['background_wait', handleOpenCodeBackgroundWait],
]);

export function handleOpenCodeEvent(
  { obj: value, onEvent, state }: { obj: unknown; onEvent: StreamEventHandler; state: ParserState },
  _optional: Record<string, never> = {},
): boolean {
  const obj = getRecord({ value });
  if (!obj) return false;
  const sessionId = nonEmptyString({ value: obj.sessionID });
  if (sessionId && state.opencode.sessionId !== sessionId) {
    state.opencode.sessionId = sessionId;
    state.opencode.providerError = undefined;
  }
  if (obj.type === 'step_finish') state.opencode.providerError = undefined;
  return dispatchFrame({ handlers: OPENCODE_FRAME_HANDLERS, obj, onEvent, state });
}


export function openCodeStartupParser({ trace }: { trace: StartupTrace }, _optional: Record<string, never> = {}): typeof handleOpenCodeEvent {
  let seen = false;
  return ({ obj, onEvent, state }) => handleOpenCodeEvent({ obj, state, onEvent: event => {
    // Session setup and CLI errors can arrive before the provider has produced any output.
    if (!seen && (event.type === 'text_delta' || event.type === 'tool_use')) {
      seen = true;
      trace({ name: 'stream.first-provider-output', phase: 'point' });
    }
    onEvent(event);
  } });
}

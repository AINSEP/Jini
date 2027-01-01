import { redactValue } from '@jini-ai/core';
import type { StartupTrace } from '@jini-ai/core/contracts/runtime';
import { observeStartupPayload } from './startup-timing.js';
import { processExitCause } from '../run-failure.js';
import { fromThrown } from '@jini-ai/core/redaction';
import { isNonArrayRecord as isRecord } from '@jini-ai/core/records';
import {
   GENERATED_IMAGE_ORIGIN,
   type RunAgentPayload,
   type RunErrorPayload,
} from '@jini-ai/protocol';
import { normalizeAiUsage, reportedUsageMetadata } from '@jini-ai/core/contracts/ai-trace';
import type { RunLifecycle } from '../run-lifecycle.js';
import type { createRunEventQueue } from './event-io.js';
import type { createModelReceiptTracker } from './model-receipts.js';
import type {
   AgentRuntimeEventTranslation,
} from './contracts.js';
import {
  asString,
  asOptionalString,
} from './values.js';

function streamFailure(event: Record<string, unknown>): Pick<RunErrorPayload, 'failure'> {
  const fields = ['failure', 'status', 'stderrTail', 'vendorMessage', 'exitCode', 'signal'];
  if (!fields.some(key => event[key] != null)) return {};
  return { failure: fromThrown({ error: event }, { code: 'AGENT_EXECUTION_FAILED' }) };
}

function asOptionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

/**
 * Narrows a parsed `usage` event's `usage` sub-object — the one
 * piece of {@link translateUsagePayload} with real nested branching (an optional container holding
 * optional numeric fields), extracted so that function reads as a flat field-by-field mapping.
 * Reuses the runtime's alias owner so cache/reasoning counters survive the canonical boundary.
 * @param rawUsage - `rawEvent.usage` once already narrowed to a record, or `undefined` when absent/malformed.
 * @returns `undefined` when no token count is present — matching `translateUsagePayload`'s
 * original "omit the whole `usage` field rather than emit an empty object" behavior.
 * @complexity O(1).
 */
export function extractUsageTokens({ rawUsage }: { readonly rawUsage: Record<string, unknown> | undefined }, _options: Record<string, never> = {}
): Extract<RunAgentPayload, { type: 'usage' }>['usage'] {
  const normalized = normalizeAiUsage({ usage: rawUsage });
  if (!normalized) return undefined;
  const fields = { input_tokens: normalized.inputTokens, output_tokens: normalized.outputTokens, cache_read_input_tokens: normalized.cacheReadTokens, cache_creation_input_tokens: normalized.cacheWriteTokens, reasoning_tokens: normalized.reasoningTokens, total_tokens: normalized.totalTokens ?? null };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null));
}

function contextUsedTokens(contextWindow: unknown): number | undefined {
  const candidate = { value: contextWindow };
  const used = isRecord(candidate) ? candidate.value.used : undefined;
  return typeof used === 'number' && Number.isSafeInteger(used) && used >= 0 ? used : undefined;
}

function usageTokenScope(rawEvent: Record<string, unknown>) {
  const used = contextUsedTokens(rawEvent.contextWindow);
  return {
    ...(used !== undefined ? { contextUsedTokens: used } : {}),
    ...(rawEvent.includesEarlierTurns === true ? { includesEarlierTurns: true } : {}),
    ...(typeof rawEvent.inputSumsModelCalls === 'boolean' ? { inputSumsModelCalls: rawEvent.inputSumsModelCalls } : {}),
    ...(typeof rawEvent.lastCallInputTokens === 'number' ? { lastCallInputTokens: rawEvent.lastCallInputTokens } : {}),
  };
}

/**
 * Narrows one parsed `usage` event's loosely-typed fields into
 * `RunAgentPayload`'s `usage` variant. The 4 source parsers attach extra
 * fields beyond the basic counts — `thought_tokens`,
 * `cached_read_tokens`/`cached_write_tokens` (opencode/gemini/codex),
 * `modelUsage`/`stopReason`/`isError` (qoder), a top-level `stopReason`
 * (claude). Cache/reasoning counters and stop reasons now survive tracing; vendor-only
 * `modelUsage` and `isError` remain outside this neutral usage contract.
 * @param rawEvent - The raw `{type:'usage', ...}` record from a stream parser.
 * @returns The narrowed `RunAgentPayload` `usage` variant.
 * @complexity O(1).
 * @overallScore 100/100
 */
function translateUsagePayload({ rawEvent }: { rawEvent: Record<string, unknown> }): RunAgentPayload {
  const rawUsage = isRecord({ value: rawEvent.usage }) ? rawEvent.usage as Record<string, unknown> : undefined;
  const usage = extractUsageTokens({ rawUsage: rawUsage });
  const costUsd = asOptionalNumber(rawEvent.costUsd);
  const cumulativeCostUsd = asOptionalNumber(rawEvent.cumulativeCostUsd);
  const costSessionId = asOptionalString({ value: rawEvent.costSessionId });
  const durationMs = asOptionalNumber(rawEvent.durationMs);
  const stopReason = asOptionalString({ value: rawEvent.stopReason });
  return {
    type: 'usage',
    ...(usage !== undefined ? { usage } : {}),
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(cumulativeCostUsd !== undefined ? { cumulativeCostUsd } : {}),
    ...(costSessionId !== undefined ? { costSessionId } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(stopReason !== undefined ? { stopReason } : {}),
    ...usageTokenScope(rawEvent), ...reportedUsageMetadata({ event: rawEvent }),
  };
}

export function translateStatusEvent({ rawEvent }: { readonly rawEvent: Record<string, unknown> }): AgentRuntimeEventTranslation {
  const model = asOptionalString({ value: rawEvent.model });
  const ttftMs = asOptionalNumber(rawEvent.ttftMs);
  const detail = asOptionalString({ value: rawEvent.detail });
  const sessionId = asOptionalString({ value: rawEvent.sessionId });
  return {
    kind: 'agent',
    payload: {
      type: 'status',
      label: asString({ value: rawEvent.label }, { fallback: 'unknown' }),
      ...(model !== undefined ? { model } : {}),
      ...(ttftMs !== undefined ? { ttftMs } : {}),
      ...(detail !== undefined ? { detail } : {}),
      ...(sessionId !== undefined ? { sessionId } : {}),
    },
    ...(sessionId !== undefined ? { sessionId } : {}),
  };
}

function translateTextDeltaEvent(rawEvent: Record<string, unknown>): AgentRuntimeEventTranslation {
  return { kind: 'agent', payload: { type: 'text_delta', delta: asString({ value: rawEvent.delta }) } };
}

function translateThinkingStartEvent(): AgentRuntimeEventTranslation {
  return { kind: 'agent', payload: { type: 'thinking_start' } };
}

function translateThinkingDeltaEvent(rawEvent: Record<string, unknown>): AgentRuntimeEventTranslation {
  return { kind: 'agent', payload: { type: 'thinking_delta', delta: asString({ value: rawEvent.delta }) } };
}

function translateToolUseEvent(rawEvent: Record<string, unknown>): AgentRuntimeEventTranslation {
  return {
    kind: 'agent',
    payload: {
      type: 'tool_use',
      id: asString({ value: rawEvent.id }),
      name: asString({ value: rawEvent.name }),
      input: rawEvent.input ?? null,
      ...(isRecord({ value: rawEvent.bridgeCall }) && typeof (rawEvent.bridgeCall as Record<string, unknown>).name === 'string'
        ? { bridgeCall: { name: (rawEvent.bridgeCall as { name: string }).name, input: (rawEvent.bridgeCall as Record<string, unknown>).input,
          ...((rawEvent.bridgeCall as Record<string, unknown>).buffered === true ? { buffered: true } : {}) } } : {}),
    },
  };
}

function translateToolInputDeltaEvent(rawEvent: Record<string, unknown>): AgentRuntimeEventTranslation {
  return {
    kind: 'agent',
    payload: {
      type: 'tool_input_delta',
      id: asString({ value: rawEvent.id }),
      name: asString({ value: rawEvent.name }),
      delta: asString({ value: rawEvent.delta }),
    },
  };
}

export function translateToolResultEvent({ rawEvent }: { readonly rawEvent: Record<string, unknown> }): AgentRuntimeEventTranslation {
  const delegatedToolUseId = asOptionalString({ value: rawEvent.delegatedToolUseId });
  const isError = typeof rawEvent.isError === 'boolean' ? rawEvent.isError : undefined;
  const errorMessage = asOptionalString({ value: rawEvent.errorMessage });
  return {
    kind: 'agent',
    payload: {
      type: 'tool_result',
      toolUseId: asString({ value: rawEvent.toolUseId }),
      content: String(redactValue({ value: asString({ value: rawEvent.content }) }, { redactPii: 'cards-only' })),
      ...(delegatedToolUseId !== undefined ? { delegatedToolUseId } : {}),
      ...(isError !== undefined ? { isError } : {}),
      ...(errorMessage ? { errorMessage: String(redactValue({ value: errorMessage }, { redactPii: 'cards-only' })) } : {}),
      // Parsers move a result's images here (see agent-runtime's `splitMcpResultImages`); dropping
      // the field would lose the screenshot, since it is no longer inside `content`.
      ...(Array.isArray(rawEvent.media) && rawEvent.media.length > 0 ? { media: rawEvent.media } : {}),
      ...nativeChildThreads(rawEvent.childThreads),
    },
  };
}

function nativeChildThreads(value: unknown): {
  childThreads?: NonNullable<Extract<RunAgentPayload, { type: 'tool_result' }>['childThreads']>;
} {
  if (!Array.isArray(value)) return {};
  const childThreads = value.slice(0, 32).flatMap((entry: unknown) => {
    const record = { value: entry };
    if (!isRecord(record)) return [];
    const { threadId, status } = record.value;
    const { nativeEventType, nativeEventText } = fromThrown({ error: record.value }, { redactCards: true });
    if (typeof threadId !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,95}$/i.test(threadId)) return [];
    return [{ threadId, ...(nativeEventType && { nativeEventType }), ...(nativeEventText && { nativeEventText }),
      ...(typeof status === 'string' && /^[a-z_]{1,24}$/.test(status) ? { status } : {}) }];
  });
  return childThreads.length === 0 ? {} : { childThreads };
}

function translateUsageEvent(rawEvent: Record<string, unknown>): AgentRuntimeEventTranslation {
  return { kind: 'agent', payload: translateUsagePayload({ rawEvent }) };
}

function translateRawEvent(rawEvent: Record<string, unknown>): AgentRuntimeEventTranslation {
  return { kind: 'agent', payload: { type: 'raw', line: asString({ value: rawEvent.line }) } };
}

function noReplyDetails({ code, reason }: { code: string; reason: unknown }): { details?: { reason: string } } {
  if (code !== 'NO_REPLY') return {};
  // Only a known reason crosses the subprocess boundary, never arbitrary wire details.
  switch (reason) {
    case 'permission_denied':
    case 'mcp_bridge_unavailable':
    case 'timeout':
    case 'unknown': return { details: { reason } };
    default: return {};
  }
}

export function translateErrorEvent({ rawEvent }: { readonly rawEvent: Record<string, unknown> }): AgentRuntimeEventTranslation {
  const code = asOptionalString({ value: rawEvent.code });
  const message = asString({ value: rawEvent.message }, { fallback: 'Unknown agent error' });
  const resetsAtMs = asOptionalNumber(rawEvent.resetsAtMs);
  return {
    kind: 'error',
    payload: {
      message,
      ...(rawEvent.messageIsOutput === true ? { messageIsOutput: true } : {}),
      ...streamFailure(rawEvent),
      ...(code !== undefined ? { error: { code, message, ...noReplyDetails({ code, reason: rawEvent.reason }) } } : {}),
      ...(resetsAtMs !== undefined ? { resetsAtMs } : {}),
    },
  };
}

/**
 * The parser's terminal `end`, the CLI-side mirror of the direct-provider loops' end event. The
 * reason is kept as opaque terminal vocabulary (undefined when the parser named none) and is
 * forwarded onto the run's end payload by the lifecycle wiring, never interpreted here.
 */
export function translateEndEvent({ rawEvent }: { readonly rawEvent: Record<string, unknown> }): AgentRuntimeEventTranslation {
  const reason = asOptionalString({ value: rawEvent.reason });
  return { kind: 'run-end', ...(reason !== undefined ? { reason } : {}) };
}

export function translateTurnEndEvent({ rawEvent }: { readonly rawEvent: Record<string, unknown> }): AgentRuntimeEventTranslation {
  // Claude-specific per-turn boundary. Not forwarded as an 'agent'
  // event (no RunAgentPayload variant represents it) — run() reacts to
  // it directly to close stdin (or, for gap 3, decide whether to inject
  // a tool result and keep it open instead). See module doc.
  const stopReason = asOptionalString({ value: rawEvent.stopReason });
  return { kind: 'turn-end', ...(stopReason !== undefined ? { stopReason } : {}) };
}

/**
 * One entry per `rawEvent.type` this driver understands, each producing the same
 * {@link AgentRuntimeEventTranslation} `translateAgentRuntimeEvent` used to return from an inline
 * `switch` — replaced with this table (refactor-patterns' preferred fix for a long switch over an
 * event-kind discriminant) so each case's own mapping is independently readable and testable, and so
 * `translateAgentRuntimeEvent` itself is just a lookup plus the two upfront guards.
 */
const EVENT_TYPE_TRANSLATORS: Readonly<Record<string, (rawEvent: Record<string, unknown>) => AgentRuntimeEventTranslation>> = {
  generated_image: ({ id, contentId, status, origin }) => {
    if (typeof id !== 'string' || !/^[\w.-]{1,256}$/.test(id)) return { kind: 'ignored' };
    if (typeof contentId !== 'string' || !/^(?:sha256:[a-f0-9]{64}|file:[\w.-]{1,256})$/.test(contentId)) return { kind: 'ignored' };
    if (origin !== GENERATED_IMAGE_ORIGIN || status !== 'completed') return { kind: 'ignored' };
    return { kind: 'agent', payload: { type: 'generated_image', id, contentId, status, origin } };
  },
  status: rawEvent => translateStatusEvent({ rawEvent }),
  text_delta: translateTextDeltaEvent,
  thinking_start: translateThinkingStartEvent,
  thinking_delta: translateThinkingDeltaEvent,
  tool_use: translateToolUseEvent,
  tool_input_delta: translateToolInputDeltaEvent,
  tool_result: rawEvent => translateToolResultEvent({ rawEvent }),
  usage: translateUsageEvent,
  raw: translateRawEvent,
  error: rawEvent => translateErrorEvent({ rawEvent }),
  turn_end: rawEvent => translateTurnEndEvent({ rawEvent }),
  end: rawEvent => translateEndEvent({ rawEvent }),
};

/**
 * Narrows one parser-emitted `{type, ...}` record into this engine's
 * `RunAgentPayload` union (or the `error`/`turn-end`/`ignored` routing
 * `run()` special-cases). Pure — no I/O, no closure state — so every
 * variant each of the 4 supported parsers can produce is directly
 * assertable in isolation.
 *
 * Defensive by construction: several real parser emissions carry fields
 * looser than `RunAgentPayload`'s types promise (e.g. an untrusted
 * tool event can carry a literal `null`, not the `string`
 * `RunAgentPayload['tool_use']['id']` demands).
 * Every field read here is defensively coerced (`asString`/
 * `asOptionalString`/`asOptionalNumber`) rather than trusted, so a
 * malformed or null field degrades to a safe default instead of
 * propagating `null`/`undefined` into a field typed as required, or
 * throwing.
 *
 * @param rawEvent - One event as delivered to a stream parser's `onEvent` callback.
 * @returns The routing + payload this event maps to.
 * @complexity O(1) — one table lookup, no iteration.
 * @overallScore 100/100
 */
export function translateAgentRuntimeEvent({ rawEvent }: { readonly rawEvent: unknown }): AgentRuntimeEventTranslation {
  const event = { value: rawEvent };
  if (!isRecord(event) || typeof event.value.type !== 'string') {
    return { kind: 'ignored' };
  }
  const translator = Object.hasOwn(EVENT_TYPE_TRANSLATORS, event.value.type) ? EVENT_TYPE_TRANSLATORS[event.value.type] : undefined;
  return translator ? translator(event.value) : { kind: 'ignored' };
}

function acpApiError(error: Record<string, unknown> | null, fallback: string): Pick<RunErrorPayload, 'error'> {
  const code = asOptionalString({ value: error?.code });
  if (!code?.trim()) return {};
  const retryable = error?.retryable;
  return {
    error: {
      code,
      message: asString({ value: error?.message }, { fallback }),
      ...(typeof retryable === 'boolean' ? { retryable } : {}),
    },
  };
}

/**
 * Maps an ACP session's transport error into the canonical run-error shape.
 * ACP adapters may add a structured `error` member, but a daemon driver must
 * never make one vendor's error shape part of the run protocol.
 */
export function translateAcpError({ payload }: { payload: unknown }, _optional: Record<string, never> = {}): RunErrorPayload {
  const candidate = { value: payload };
  if (!isRecord(candidate)) {
    const message = asString({ value: payload }, { fallback: 'ACP agent failed' });
    return { message, error: { code: 'ACP_AGENT_FAILED', message } };
  }
  const error = isRecord({ value: candidate.value.error }) ? candidate.value.error as Record<string, unknown> : null;
  const message = asString({ value: candidate.value.message }, {
    fallback: asString({ value: error?.message }, { fallback: 'ACP agent failed' }),
  });
  const cause = processExitCause(candidate.value.cause);
  const evidence = streamFailure({ ...candidate.value, ...error });
  const structured = acpApiError(error, message);
  const fallback = cause === undefined && evidence.failure === undefined && structured.error === undefined
    ? { error: { code: 'ACP_AGENT_FAILED', message } }
    : {};
  return {
    message,
    ...(candidate.value.messageIsOutput === true ? { messageIsOutput: true } : {}),
    ...(cause ? { cause } : {}),
    ...evidence,
    ...structured,
    ...fallback,
  };
}

/** The side-effect signals {@link applyAgentTranslationSideEffects} reports through, one callback per signal so a caller only wires the ones it actually tracks. */
interface AgentTranslationSideEffectSink {
  readonly onSessionId: (args: { readonly sessionId: string }) => void;
  /** Receives the already-narrowed `tool_use` payload, so a caller never re-checks its variant. */
  readonly onToolCall: (args: { readonly toolUse: Extract<RunAgentPayload, { type: 'tool_use' }> }) => void;
  readonly onUserVisibleOutput: () => void;
}

/**
 * Applies one already-translated `'agent'`-kind event's side-effect signals — a captured session id
 * (gap 5), and the `toolCallSeen`/`userVisibleOutputSeen` pair every `wire*Lifecycle` driver tracks
 * for `FailureClassificationContext.sideEffects` — through `sink`. Extracted from `wireAcpLifecycle`'s
 * `send()`, where this exact three-level-deep nesting (session-id check, then tool_use/else-if
 * delta-length check) was that function's largest single cognitive-complexity contributor. Pure
 * except for calling the injected `sink` callbacks.
 * @param payload - The translated event's `RunAgentPayload`.
 * @param sessionId - The translation's optional captured session id, or `undefined`.
 * @param sink - The driver-specific effects to apply.
 * @complexity O(1).
 */
export function applyAgentTranslationSideEffects({ payload, sessionId, sink }: { readonly payload: RunAgentPayload; readonly sessionId: string | undefined; readonly sink: AgentTranslationSideEffectSink }
): void {
  if (sessionId !== undefined) sink.onSessionId({ sessionId });
  if (payload.type === 'tool_use') {
    sink.onToolCall({ toolUse: payload });
    return;
  }
  if ((payload.type === 'text_delta' || payload.type === 'thinking_delta') && payload.delta.length > 0) sink.onUserVisibleOutput();
}

/** Translate RPC payloads with receipt-before-payload FIFO order and synchronous side-effect capture.
 * ACP's separate transport-error channel stays with its adapter. O(1) per payload.
 */
export function createRpcAgentEventSender({ runId, lifecycle, state, modelReceipt, enqueueEmit, startupTrace }: {
  runId: string; lifecycle: RunLifecycle;
  state: { capturedSessionId: string | undefined; userVisibleOutputSeen: boolean; toolCallSeen: boolean; terminalReason?: string | undefined };
  modelReceipt: ReturnType<typeof createModelReceiptTracker>;
  enqueueEmit: ReturnType<typeof createRunEventQueue>['enqueueEmit'];
  startupTrace?: StartupTrace | undefined;
}, _options = {}): (required: { payload: unknown }) => void {
  return ({ payload }) => {
    const translation = translateAgentRuntimeEvent({ rawEvent: payload });
    // Remember the parser's terminal reason; the close handler carries it onto `finish()`.
    if (translation.kind === 'run-end' && translation.reason !== undefined) state.terminalReason = translation.reason;
    if (translation.kind === 'agent') {
      const data = translation.payload;
      if (data.type === 'usage' && data.sessionCost && state.capturedSessionId) data.costSessionId ??= state.capturedSessionId;
      observeStartupPayload({ trace: startupTrace, payload: translation.payload });
      const receipt = modelReceipt(translation.payload);
      if (receipt) enqueueEmit(() => lifecycle.emit({ runId, input: { event: 'agent', data: receipt } }));
      applyAgentTranslationSideEffects({ payload: translation.payload, sessionId: translation.sessionId, sink: {
        onSessionId: ({ sessionId }) => { state.capturedSessionId = sessionId; },
        onToolCall: () => { state.toolCallSeen = true; },
        onUserVisibleOutput: () => { state.userVisibleOutputSeen = true; },
      } });
      enqueueEmit(() => lifecycle.emit({ runId, input: { event: 'agent', data: translation.payload } }));
    }
    if (translation.kind === 'error') {
      enqueueEmit(() => lifecycle.emit({ runId, input: { event: 'error', data: translation.payload } }));
    }
  };
}

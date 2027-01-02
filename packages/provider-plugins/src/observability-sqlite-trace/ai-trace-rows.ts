import { spanStartStatement } from './observability-rows.js';
import type {
  AiCapturedText, AiContentCapture, AiTraceEvent, AiTraceModelTurn, AiTracePayloadSizes,
  AiTraceRunFinished, AiTraceRunStarted, AiTraceToolCall, AiTokenUsage,
} from '@jini-ai/core/contracts/ai-trace';
import { keepTextStart } from '@jini-ai/core/redaction';
import type { SqliteTraceTags } from './contract.js';
import type { TraceErrorText } from '@jini-ai/core/errors/group';
import { mask, maskErrorText } from './redaction.js';
import { RUN_KEY, TOOL_KEY, TURN_KEY, update, upsert, type Statement } from './statements.js';

export interface AiTraceRowSettings {
  tags: SqliteTraceTags;
  secrets: readonly string[];
  homeDir?: string | undefined;
  capture: AiContentCapture;
  errorText: TraceErrorText;
  recordAiCost?: boolean;
}

/** Time columns are integers in a strict table, and a host's clock may give fractions. */
function whole<Time extends number | null>(ms: Time): Time {
  return (ms === null ? null : Math.round(ms)) as Time;
}

function captured({ value, settings }: { value: AiCapturedText | null; settings: AiTraceRowSettings }): { chars: number | null; bytes: number | null; text: string | null } {
  if (value === null || settings.capture === 'off') return { chars: null, bytes: null, text: null };
  const text = settings.capture === 'full' && value.text !== undefined ? mask({ text: value.text, secrets: settings.secrets }) : null;
  return { chars: value.chars, bytes: value.bytes ?? null, text };
}

function errorText({ message, label, settings }: { message: string | null; label: string; settings: AiTraceRowSettings }): string | null {
  if (message === null) return null;
  return settings.errorText === 'redacted' ? maskErrorText({ text: message, secrets: settings.secrets, homeDir: settings.homeDir }) : label;
}

/** A turn's or run's message. One marked as output is saved as its label below full capture, also when
 * a host hands events to this store directly, with nothing before it to narrow them. */
function messageText({ message, isOutput, label, settings }: {
  message: string | null; isOutput: boolean | undefined; label: string; settings: AiTraceRowSettings;
}): string | null {
  const withheld = message !== null && isOutput === true && settings.capture !== 'full';
  return errorText({ message: withheld ? label : message, label, settings });
}

function diagnosticMessage(input: Parameters<typeof messageText>[0]): string | null {
  return messageText({ ...input, settings: { ...input.settings, capture: 'metadata' } });
}

/** A failed call's error message is kept at every capture level while error text is saved. Without
 * one (its source sent only output), `null` leaves the column to the capture policy. */
function toolFailureText({ event, settings }: { event: AiTraceToolCall; settings: AiTraceRowSettings }): string | null {
  if (!event.isError || settings.errorText !== 'redacted') return null;
  return errorText({ message: event.errorText ?? null, label: 'tool_error', settings });
}

/** A code is a label, but its sender chooses the text. */
function errorCode({ code, settings }: { code: string | null | undefined; settings: AiTraceRowSettings }): string | null {
  return code === null || code === undefined ? null : maskErrorText({ text: code, secrets: settings.secrets, homeDir: settings.homeDir });
}

function reportedModel({ event, settings }: { event: AiTraceRunStarted | AiTraceModelTurn; settings: AiTraceRowSettings }): string | null {
  const model = event.model?.trim();
  return model ? mask({ text: model, secrets: settings.secrets }) : null;
}

/** A run can start before the CLI identifies its model. Keep the launch model if supplied,
 * otherwise retain the first actual report. Later switches remain visible on their own turns. */
export function fillRunModel({ event, settings }: { event: AiTraceModelTurn; settings: AiTraceRowSettings }): Statement {
  const { app, scenario, commit } = settings.tags;
  return {
    sql: `UPDATE runs SET model = ? WHERE app = ? AND scenario = ? AND "commit" = ?
      AND trace_id = ? AND (model IS NULL OR trim(model) = '')`,
    params: [reportedModel({ event, settings }), app, scenario, commit, event.traceId],
    bound: { table: 'runs', columns: ['model'] },
  };
}

/** A host may supply the prompt only after `run_started`, so it arrives on the first model turn.
 * The run takes it then, unless it already has its own. */
export function fillRunInput({ event, settings }: { event: AiTraceModelTurn; settings: AiTraceRowSettings }): Statement {
  const input = captured({ value: event.input, settings });
  const { app, scenario, commit } = settings.tags;
  return {
    sql: `UPDATE runs SET input_chars = ?, input_text = ? WHERE app = ? AND scenario = ? AND "commit" = ?
      AND trace_id = ? AND input_chars IS NULL AND input_text IS NULL`,
    params: [input.chars, input.text, app, scenario, commit, event.traceId],
    bound: { table: 'runs', columns: ['input_chars', 'input_text'] },
  };
}

function runStart({ event, settings }: { event: AiTraceRunStarted; settings: AiTraceRowSettings }): Statement {
  const input = captured({ value: event.input, settings });
  return upsert({ table: 'runs', conflictOn: RUN_KEY, row: {
    ...settings.tags, trace_id: event.traceId, run_id: event.runId, agent_id: mask({ text: event.agentId, secrets: settings.secrets }),
    provider: event.provider === null ? null : mask({ text: event.provider, secrets: settings.secrets }), model: reportedModel({ event, settings }), session_id: event.sessionId,
    started_at: whole(event.at), input_chars: input.chars, input_text: input.text,
    tags: JSON.stringify((event.tags ?? []).map(text => mask({ text, secrets: settings.secrets }))),
    parent_trace_id: event.parentTrace?.traceId ?? null, parent_span_id: event.parentTrace?.spanId ?? null,
  } });
}

const UNREPORTED_USAGE: AiTokenUsage = {
  inputTokens: null, outputTokens: null, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null,
};

function finiteCost(value: number | null): number | null {
  // SQLite can store infinite values, which cannot round-trip over the read API.
  return value !== null && Number.isFinite(value) && value >= 0 ? value : null;
}

function turnCost(event: AiTraceModelTurn, settings: AiTraceRowSettings) {
  // The default policy leaves legacy cost columns untouched.
  if (!settings.recordAiCost) return {};
  const cost = finiteCost(event.costUsd);
  return { cost_usd: cost, cost_source: cost === null ? null : event.costSource };
}

function modelTurn({ event, settings }: { event: AiTraceModelTurn; settings: AiTraceRowSettings }): Statement {
  const input = captured({ value: event.input, settings });
  const output = captured({ value: event.output, settings });
  const reasoning = captured({ value: event.reasoning, settings });
  const usage = event.usage ?? UNREPORTED_USAGE;
  return upsert({ table: 'turns', conflictOn: TURN_KEY, row: {
    ...settings.tags, trace_id: event.traceId, turn_id: event.turnId, turn_index: event.index,
    started_at: whole(event.startedAt), ended_at: whole(event.endedAt), model: reportedModel({ event, settings }),
    input_chars: input.chars, input_text: input.text, output_chars: output.chars, output_text: output.text,
    reasoning_chars: reasoning.chars, reasoning_text: reasoning.text,
    input_tokens: usage.inputTokens, output_tokens: usage.outputTokens,
    cache_read_tokens: usage.cacheReadTokens, cache_write_tokens: usage.cacheWriteTokens,
    reasoning_tokens: usage.reasoningTokens, total_tokens: usage.totalTokens ?? null,
    ...turnCost(event, settings),
    ttft_ms: whole(event.ttftMs), first_event_ms: whole(event.firstEventMs ?? null), stop_reason: event.stopReason === null ? null : mask({ text: event.stopReason, secrets: settings.secrets }),
    error_message: messageText({ message: event.error, isOutput: event.errorIsOutput, label: 'model_error', settings }),
    diagnostic_message: diagnosticMessage({ message: event.error, isOutput: event.errorIsOutput, label: 'model_error', settings }),
    error_code: errorCode({ code: event.errorCode, settings }),
    tool_call_count: event.toolCallCount ?? null,
  } });
}

function safeToolLink(value: string, settings: AiTraceRowSettings): string | null {
  // Never persist a link that was redacted or is too long to be a stable identity.
  return /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(value) && mask({ text: value, secrets: settings.secrets }) === value ? value : null;
}

function childThreadJson({ event, settings }: { event: AiTraceToolCall; settings: AiTraceRowSettings }): string | null {
  if (!event.childThreads) return null;
  const safe = event.childThreads.slice(0, 32).flatMap(({ threadId, status, nativeEventType, nativeEventText }) => {
    if (!safeToolLink(threadId, settings)) return [];
    const masked = settings.errorText === 'redacted' && nativeEventText
      ? maskErrorText({ text: nativeEventText, secrets: settings.secrets, homeDir: settings.homeDir }) : undefined;
    return [{ threadId, status: errorCode({ code: status, settings }),
      ...(nativeEventType && { nativeEventType: errorCode({ code: nativeEventType, settings }) }),
      ...(masked && { nativeEventText: keepTextStart({ text: masked, max: 512 }) }) }];
  });
  return safe.length === 0 ? null : JSON.stringify(safe);
}

function toolCall({ event, settings }: { event: AiTraceToolCall; settings: AiTraceRowSettings }): Statement {
  const input = captured({ value: event.input, settings });
  const output = captured({ value: event.output, settings });
  const diagnostic = toolFailureText({ event, settings });
  return upsert({ table: 'tool_calls', conflictOn: TOOL_KEY, row: {
    ...settings.tags, trace_id: event.traceId, tool_call_id: event.toolCallId, turn_id: event.turnId,
    name: mask({ text: event.name, secrets: settings.secrets }),
    input_chars: input.chars, input_bytes: input.bytes, input_text: input.text,
    output_chars: output.chars, output_bytes: output.bytes,
    // A captured result (full capture) wins: it is the whole output, the message only says what failed.
    output_text: output.text ?? diagnostic, diagnostic_message: diagnostic,
    image_count: event.imageCount ?? null, image_bytes: event.imageBytes ?? null,
    is_error: event.isError ? 1 : 0, abandoned: Number(event.abandoned === true),
    error_class: errorCode({ code: event.errorClass, settings }),
    failure_stage: errorCode({ code: event.failureStage, settings }),
    bridge_tool_use_id: event.bridgeToolUseId === undefined ? null : safeToolLink(event.bridgeToolUseId, settings),
    delegated_tool_use_id: event.delegatedToolUseId === undefined ? null : safeToolLink(event.delegatedToolUseId, settings),
    child_threads_json: childThreadJson({ event, settings }),
    started_at: whole(event.startedAt), ended_at: whole(event.endedAt),
  } });
}

/** Host-measured sizes land on the already-recorded turn; an unknown turn is a no-op. */
export function turnPayloadStatement({ payload, settings }: { payload: AiTracePayloadSizes; settings: AiTraceRowSettings }): Statement {
  const { app, scenario, commit } = settings.tags;
  return update({ table: 'turns', where: { app, scenario, commit, trace_id: payload.traceId, turn_id: payload.turnId }, row: {
    raw_frames: payload.rawFrames, raw_bytes: payload.rawBytes, events_json_bytes: payload.eventsJsonBytes,
  } });
}

function runTerminalFields({ event, settings }: { event: AiTraceRunFinished; settings: AiTraceRowSettings }) {
  return {
    ended_at: whole(event.at), outcome: event.outcome,
    error_message: messageText({
      message: event.error?.message ?? null, isOutput: event.error?.messageIsOutput, label: 'run_error', settings,
    }),
    diagnostic_message: diagnosticMessage({
      message: event.error?.message ?? null, isOutput: event.error?.messageIsOutput, label: 'run_error', settings,
    }),
    error_code: errorCode({ code: event.error?.code, settings }),
  };
}

/** A recovery may only close an existing, open trace; missing starts and completed runs stay intact. */
export function interruptedRunUpdate({ event, settings }: { event: AiTraceRunFinished; settings: AiTraceRowSettings }): Statement {
  const statement = update({ table: 'runs', row: runTerminalFields({ event, settings }),
    where: { ...settings.tags, trace_id: event.traceId } });
  return { ...statement, sql: statement.sql + ' AND ended_at IS NULL' };
}

function runFinish({ event, settings }: { event: AiTraceRunFinished; settings: AiTraceRowSettings }): Statement {
  return upsert({ table: 'runs', conflictOn: RUN_KEY, row: {
    ...settings.tags, trace_id: event.traceId, ...runTerminalFields({ event, settings }),
    turns: event.totals.turns, tool_calls: event.totals.toolCalls, tool_errors: event.totals.toolErrors,
    input_tokens: event.totals.inputTokens, output_tokens: event.totals.outputTokens,
    // A fresh run policy cannot erase cost fields already written by another enabled writer.
    ...(settings.recordAiCost ? { cost_usd: finiteCost(event.totals.costUsd) } : {}),
  } });
}

/** One AI trace event as the row it belongs to. Exhaustive over the event union. */
export function aiTraceStatement({ event, settings }: { event: AiTraceEvent; settings: AiTraceRowSettings }): Statement {
  switch (event.kind) {
    case 'run_started': return runStart({ event, settings });
    case 'model_turn': return modelTurn({ event, settings });
    case 'tool_call': return toolCall({ event, settings });
    case 'run_finished': return runFinish({ event, settings });
  }
}

export function attemptStatements(event: AiTraceRunFinished, settings: AiTraceRowSettings): Statement[] {
  return (event.attempts ?? []).map(({ at, attempt, recovered, code }) => spanStartStatement({
    settings, input: {
      spanId: event.traceId + ':attempt:' + attempt, traceId: event.traceId, parentSpanId: null,
      kind: 'operation', name: 'provider.attempt', startedAt: whole(at),
      completion: { endedAt: whole(at), failed: !recovered, outcome: recovered ? 'recovered' : 'failed' },
      attributes: { attempt, code, recovered: Number(recovered) },
    },
  }));
}

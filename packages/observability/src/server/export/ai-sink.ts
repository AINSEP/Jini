/** @file Offers AI model turns and tool calls for export. It asks for no captured text, so none
 * reaches it; only a failure's masked message does. The run itself is exported by the recording port's
 * agent run, so it is offered here only for a failure whose message no turn has already reported. */
import { createHash } from 'node:crypto';
import type {
  AiTraceEvent, AiTraceModelTurn, AiTraceRunFinished, AiTraceRunStarted, AiTraceSink, AiTraceToolCall,
} from '@jini-ai/core/contracts/ai-trace';
import type { AiExportFields } from '@jini-ai/core/contracts/observability-module';
import { spanErrorMessage, type ExportErrorText } from './error-text.js';
import { safeModel, safeName } from './names.js';
import type { ExportSink } from './pipeline.js';
import { aiDetails, hexTraceId, mintSpanId, spanRecord, type SpanFields } from './records.js';

/** Runs that never finish must not pile up. */
const RUN_LIMIT = 500;
const FAILURE_HISTORY = 64;

type RunStart = Pick<AiTraceRunStarted, 'at' | 'agentId' | 'parentTrace' | 'provider' | 'model'>;

interface Run {
  readonly started: RunStart;
  /** Fingerprints of recent turn failures already offered, so the run's own is not sent again when it is
   * one of them. A different final failure is still sent. */
  readonly reported: Set<string>;
}
type Runs = Map<string, Run>;
interface AiSinkDependencies { readonly sink: ExportSink; readonly text: ExportErrorText }

function placed(run: RunStart | undefined, traceId: string) {
  return {
    traceId: hexTraceId(run?.parentTrace?.traceId ?? traceId), spanId: mintSpanId(),
    parentSpanId: run?.parentTrace?.spanId ?? null,
  };
}

function turnSpan(event: AiTraceModelTurn, run: RunStart | undefined, allowed: AiExportFields): SpanFields {
  const failed = event.error !== null;
  return {
    ...placed(run, event.traceId), operation: 'ai.model_turn', name: 'ai.model_turn',
    durationMs: event.endedAt - event.startedAt, outcome: failed ? 'failed' : 'ok', failed,
    errorCode: safeName(event.errorCode) ?? null,
    agentId: safeName(run?.agentId),
    ai: aiDetails(allowed, { provider: run?.provider ?? null, model: event.model ?? run?.model ?? null, usage: event.usage }),
  };
}

function toolOutcome(event: AiTraceToolCall): string {
  if (event.endedAt === null) return 'abandoned';
  return event.isError ? 'failed' : 'ok';
}

function toolSpan(event: AiTraceToolCall, run: RunStart | undefined, allowed: AiExportFields): SpanFields {
  // The same check as the tool name among the AI details: a tool's name may hold a slash.
  const name = allowed.toolNames ? safeModel(event.name) : undefined;
  return {
    ...placed(run, event.traceId), operation: 'ai.tool_call', name: name ?? 'ai.tool_call',
    durationMs: event.endedAt === null ? 0 : event.endedAt - event.startedAt,
    outcome: toolOutcome(event), failed: event.isError, errorCode: safeName(event.errorClass) ?? null,
    agentId: safeName(run?.agentId),
    ai: aiDetails(allowed, { toolName: event.name }),
  };
}

function runSpan(event: AiTraceRunFinished, run: RunStart | undefined): SpanFields {
  return {
    ...placed(run, event.traceId), operation: 'ai.run', name: 'ai.run',
    durationMs: run === undefined ? 0 : event.at - run.at, outcome: event.outcome, failed: true,
    errorCode: safeName(event.error?.code) ?? null, agentId: safeName(run?.agentId),
  };
}

function remember(runs: Runs, event: AiTraceRunStarted): void {
  if (runs.size >= RUN_LIMIT) runs.delete(runs.keys().next().value!);
  // Only the fields used by export records need to survive until the next event.
  const { at, agentId, parentTrace, provider, model } = event;
  const started = { at, agentId, provider, model, ...(parentTrace === undefined ? {} : { parentTrace: { ...parentTrace } }) };
  runs.set(event.traceId, { started, reported: new Set() });
}

const fingerprint = (message: string): string => createHash('sha256').update(message).digest('base64url').slice(0, 22);

function rememberFailure(run: Run, message: string): void {
  const key = fingerprint(message);
  // Refresh a repeated failure as it can become the final outcome of a long run.
  run.reported.delete(key);
  run.reported.add(key);
  if (run.reported.size > FAILURE_HISTORY) run.reported.delete(run.reported.keys().next().value!);
}

function finish(runs: Runs, { sink, text }: AiSinkDependencies, event: AiTraceRunFinished): void {
  const run = runs.get(event.traceId);
  runs.delete(event.traceId);
  if (event.outcome !== 'failed' || sink.allowed() === undefined) return;
  const message = spanErrorMessage(text, { error: event.error });
  if (message.errorMessage === undefined || run?.reported.has(fingerprint(message.errorMessage)) === true) return;
  sink.offer(spanRecord(sink.base(event.at), { ...runSpan(event, run?.started), ...message }));
}

function handle(runs: Runs, required: AiSinkDependencies, event: AiTraceEvent): void {
  if (event.kind === 'run_started') return remember(runs, event);
  if (event.kind === 'run_finished') return finish(runs, required, event);
  offerStep(runs, required, event);
}

function offerStep(runs: Runs, { sink, text }: AiSinkDependencies, event: AiTraceModelTurn | AiTraceToolCall): void {
  const allowed = sink.allowed();
  if (allowed === undefined) return;
  const run = runs.get(event.traceId);
  const fields = event.kind === 'model_turn' ? turnSpan(event, run?.started, allowed) : toolSpan(event, run?.started, allowed);
  const message = spanErrorMessage(text, { error: event.kind === 'model_turn' ? event.error : event.errorText });
  if (run !== undefined && event.kind === 'model_turn' && message.errorMessage !== undefined) {
    rememberFailure(run, message.errorMessage);
  }
  sink.offer(spanRecord(sink.base(event.startedAt), { ...fields, ...message }));
}

export function createExportingAiTraceSink(required: AiSinkDependencies): AiTraceSink {
  const runs: Runs = new Map();
  return {
    capture: 'off',
    get keepsErrorText() { return required.text.saved(); },
    record: (event) => handle(runs, required, event),
  };
}

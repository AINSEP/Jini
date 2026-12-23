/** @file Offers AI model turns and tool calls for export. It asks for no captured text, so none
 * reaches it. The run itself is exported by the recording port's agent run. */
import type {
  AiTraceEvent, AiTraceModelTurn, AiTraceRunStarted, AiTraceSink, AiTraceToolCall,
} from '@jini-ai/core/contracts/ai-trace';
import type { AiExportFields } from '@jini-ai/core/contracts/observability-module';
import { safeName } from './names.js';
import type { ExportSink } from './pipeline.js';
import { aiDetails, hexTraceId, mintSpanId, spanRecord, type SpanFields } from './records.js';

/** Runs that never finish must not pile up. */
const RUN_LIMIT = 500;

type Runs = Map<string, AiTraceRunStarted>;

function placed(run: AiTraceRunStarted | undefined, traceId: string) {
  return {
    traceId: hexTraceId(run?.parentTrace?.traceId ?? traceId), spanId: mintSpanId(),
    parentSpanId: run?.parentTrace?.spanId ?? null,
  };
}

function turnSpan(event: AiTraceModelTurn, run: AiTraceRunStarted | undefined, allowed: AiExportFields): SpanFields {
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

function toolSpan(event: AiTraceToolCall, run: AiTraceRunStarted | undefined, allowed: AiExportFields): SpanFields {
  const name = allowed.toolNames ? safeName(event.name) : undefined;
  return {
    ...placed(run, event.traceId), operation: 'ai.tool_call', name: name ?? 'ai.tool_call',
    durationMs: event.endedAt === null ? 0 : event.endedAt - event.startedAt,
    outcome: toolOutcome(event), failed: event.isError, errorCode: safeName(event.errorClass) ?? null,
    agentId: safeName(run?.agentId),
    ai: aiDetails(allowed, { toolName: event.name }),
  };
}

function remember(runs: Runs, event: AiTraceRunStarted): void {
  if (runs.size >= RUN_LIMIT) runs.delete(runs.keys().next().value!);
  runs.set(event.traceId, event);
}

function handle(runs: Runs, sink: ExportSink, event: AiTraceEvent): void {
  if (event.kind === 'run_started') return remember(runs, event);
  if (event.kind === 'run_finished') { runs.delete(event.traceId); return; }
  const allowed = sink.allowed();
  if (allowed === undefined) return;
  const run = runs.get(event.traceId);
  const fields = event.kind === 'model_turn' ? turnSpan(event, run, allowed) : toolSpan(event, run, allowed);
  sink.offer(spanRecord(sink.base(event.startedAt), fields));
}

export function createExportingAiTraceSink({ sink }: { readonly sink: ExportSink }): AiTraceSink {
  const runs: Runs = new Map();
  return {
    capture: 'off',
    record: (event) => handle(runs, sink, event),
  };
}

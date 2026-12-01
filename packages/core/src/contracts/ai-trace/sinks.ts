/**
 * @module ai-trace/sinks
 * Fan-out with destination capture policies, plus the in-memory recording sink.
 */
import type { AiCapturedText, AiContentCapture, AiTraceEvent, AiTraceSink } from './types.js';

/** Preserve each destination's content policy when another sink opts into full capture.
 * No prompt, response, reasoning, tool text or error prose crosses a metadata-only boundary.
 * @complexity O(1); captured text is never copied. */
function eventForCapture({ event, mode }: { event: AiTraceEvent; mode: AiContentCapture }): AiTraceEvent {
  if (mode === 'full') return event;
  const text = (value: AiCapturedText | null | undefined) => mode === 'off' || !value ? null : { chars: value.chars };
  switch (event.kind) {
    case 'run_started': return { ...event, input: text(event.input) };
    case 'model_turn': return { ...event, input: text(event.input), output: text(event.output), reasoning: text(event.reasoning), errorContent: text(event.errorContent), error: event.error === null ? null : 'model_error' };
    case 'tool_call': return { ...event, input: text(event.input), output: text(event.output) };
    case 'run_finished': return { ...event, error: event.error === null ? null : { ...event.error, message: 'run_error', content: text(event.error.content) } };
    default: {
      // Unreachable: every AiTraceEvent kind has a case above, and a new kind fails typecheck here.
      const unhandled: never = event;
      throw new TypeError(`Unknown AI trace event kind: ${String((unhandled as { kind?: unknown }).kind)}`);
    }
  }
}

export interface RecordingAiTraceSink extends AiTraceSink {
  readonly events: readonly AiTraceEvent[];
}

export function createRecordingAiTraceSink(_required: Record<string, never> = {}): RecordingAiTraceSink {
  const events: AiTraceEvent[] = [];
  return { events, record: (event) => void events.push(event) };
}

/**
 * Fans one trace out to several backends (e.g. Langfuse + a local recorder) without either knowing.
 * @param required - Independent backend ports; each is attempted even when an earlier one fails.
 * @param options - Optional failure reporter, itself guarded so logging cannot break a run.
 * @returns A port that contains record, flush, and shutdown failures per sink.
 * Full content is requested only by explicit sink opt-in; other destinations receive their own policy.
 * @complexity O(s) delivery and cleanup for s sinks; cleanup runs concurrently.
 */
export function createFanOutAiTraceSink({ sinks }: { sinks: readonly AiTraceSink[] }, { onSinkError }: { onSinkError?: (error: unknown) => void } = {}): AiTraceSink {
  return {
    capture: sinks.some((sink) => sink.capture === 'full') ? 'full' : 'metadata',
    record: (event) => {
      for (const sink of sinks) {
        try { sink.record(eventForCapture({ event, mode: sink.capture ?? 'metadata' })); } catch (error) { reportError({ error, onError: onSinkError }); }
      }
    },
    flush: async () => {
      await Promise.all(sinks.map(async (sink) => {
        try { await sink.flush?.(); } catch (error) { reportError({ error, onError: onSinkError }); }
      }));
    },
    shutdown: async () => {
      await Promise.all(sinks.map(async (sink) => {
        try { await sink.shutdown?.(); } catch (error) { reportError({ error, onError: onSinkError }); }
      }));
    },
  };
}

/** Reporting is best effort too: a host logger must never turn a tracing failure into a run failure. */
export function reportError({ error, onError }: { error: unknown; onError: ((error: unknown) => void) | undefined }, _options: Record<string, never> = {}): void {
  try { onError?.(error); } catch { /* Tracing error reporting has no effect on application work. */ }
}

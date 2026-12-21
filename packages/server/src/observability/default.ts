import { createFanOutAiTraceSink, noopAiTraceSink, type AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { combineObservabilityPorts } from '@jini-ai/diagnostics/observability';
import { createTracker } from '@jini-ai/diagnostics/observability/node';
import { openDefaultLocalTrace, type DefaultSqliteTraceOptions } from '@jini-ai/provider-plugins/observability-sqlite-trace/default';

export interface DefaultLocalObservabilityOptions extends DefaultSqliteTraceOptions {
  extraSinks?: readonly ObservabilityPort[];
  aiTraceSinks?: readonly AiTraceSink[];
}

/** Composes local diagnostics and host-supplied destinations. Close drains the local store. */
export function createDefaultLocalObservability(
  required: { appName: string; dataDir: string },
  options: DefaultLocalObservabilityOptions = {},
) {
  const local = openDefaultLocalTrace(required, options);
  const ports = [...(options.extraSinks ?? [])];
  const aiTraceSinks = [...(options.aiTraceSinks ?? [])];
  // Keep independent exporters active even when the optional local driver cannot load.
  if (local) {
    ports.unshift(local.observability);
    aiTraceSinks.unshift(local.aiTraceSink);
  }
  const observability = combineObservabilityPorts({ ports });
  return {
    observability,
    // An unavailable driver with no other AI destination uses the existing noop sink.
    aiTraceSink: aiTraceSinks.length === 0 ? noopAiTraceSink : createFanOutAiTraceSink({ sinks: aiTraceSinks }),
    tracker: createTracker({ observability }),
    close: async () => { await local?.close(); },
  };
}

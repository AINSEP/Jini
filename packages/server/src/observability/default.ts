import { createFanOutAiTraceSink, noopAiTraceSink, type AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import type { LocalTraceOpenOptions, LocalTraceOpener, ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { combineObservabilityPorts } from '@jini-ai/observability';
import { createTracker } from '@jini-ai/observability/node';

export interface DefaultLocalObservabilityOptions extends LocalTraceOpenOptions {
  appVersion?: string;
  exactSecrets?: readonly string[];
  homeDir?: string;
  appRoot?: string;
  extraSinks?: readonly ObservabilityPort[];
  aiTraceSinks?: readonly AiTraceSink[];
}

function failureAccess(record: ReturnType<NonNullable<LocalTraceOpener['openFailureRecord']>> | undefined) {
  return { failureReader: record?.timings, failureRecordingSettings: record?.settings };
}

/** Composes local diagnostics and host-supplied destinations. Close drains the local store. */
export function createDefaultLocalObservability(
  { appName, dataDir, openLocalTrace }: { appName: string; dataDir: string; openLocalTrace: LocalTraceOpener },
  options: DefaultLocalObservabilityOptions = {},
) {
  const local = openLocalTrace({ appName, dataDir }, options);
  const failures = openLocalTrace.openFailureRecord?.({ appName, dataDir }, options);
  const ports = [...(options.extraSinks ?? [])];
  const aiTraceSinks = [...(options.aiTraceSinks ?? [])];
  // Keep independent exporters active even when the optional local driver cannot load.
  if (local) {
    ports.unshift(local.observability);
    aiTraceSinks.unshift(local.aiTraceSink);
  }
  if (failures) {
    ports.push(failures.port);
    aiTraceSinks.push(failures.aiTraceSink);
  }
  const observability = combineObservabilityPorts({ ports });
  const productAnalytics = local?.productAnalytics;
  return {
    observability,
    productAnalytics,
    ...failureAccess(failures),
    // An unavailable driver with no other AI destination uses the existing noop sink.
    aiTraceSink: aiTraceSinks.length === 0 ? noopAiTraceSink : createFanOutAiTraceSink({ sinks: aiTraceSinks }),
    tracker: createTracker({ observability, ...(productAnalytics === undefined ? {} : { productAnalytics }) }),
    close: async () => {
      try { await local?.close(); } finally { await failures?.dispose(); }
    },
  };
}

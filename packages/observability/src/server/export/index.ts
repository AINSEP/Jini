/** @file Export as the server part uses it: off until the settings say otherwise. */
import { createFanOutAiTraceSink, type AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import type {
  ImportedCrash, ObservabilityExporterFactory, ObservabilityExportSettings,
} from '@jini-ai/core/contracts/observability-module';
import { createExportingAiTraceSink } from './ai-sink.js';
import { exportedThrownText, groupIdOf, type ExportErrorText } from './error-text.js';
import { createExportPipeline, type ExportPipeline, type ExportPipelineDependencies } from './pipeline.js';
import { createExportingPort } from './port.js';
import { errorRecord } from './records.js';

export { InvalidObservabilityExportTarget } from './target.js';

export interface ServerExport {
  readonly pipeline: ExportPipeline;
  port(port: ObservabilityPort): ObservabilityPort;
  aiTraceSink(sink: AiTraceSink): AiTraceSink;
  /** A crash from an earlier launch, offered when the store imports it. */
  crashImported(crash: ImportedCrash): void;
}

function sendImportedCrash(pipeline: ExportPipeline, text: ExportErrorText, crash: ImportedCrash): void {
  if (pipeline.allowed() === undefined) return;
  const base = { at: crash.at, appVersion: crash.appVersion, role: crash.role };
  pipeline.offer(errorRecord(base, {
    // The store says where it listed the crash. One that does not gets the rule with no code location.
    groupId: crash.groupId ?? groupIdOf({
      type: crash.errorType, code: crash.errorCode, operation: 'process.crash', locations: [],
    }),
    type: crash.errorType ?? 'process_crash', code: crash.errorCode, origin: null,
    traceId: crash.traceId,
    // Saved masked already; masked again so that no store can hand text past this rule.
    ...exportedThrownText(text, { error: crash }),
  }));
}

/** Settings refused at start-up leave export off and are reported; the app still starts. */
export function createServerExport(
  required: Omit<ExportPipelineDependencies, 'exporter'> & {
    readonly exporter: ObservabilityExporterFactory;
    readonly text: ExportErrorText;
  },
  optional: {
    readonly settings?: ObservabilityExportSettings | undefined;
    readonly onFailure?: ((error: unknown) => void) | undefined;
  } = {},
): ServerExport {
  const pipeline = createExportPipeline(required);
  try {
    if (optional.settings !== undefined) pipeline.apply(optional.settings);
  } catch (error) {
    optional.onFailure?.(error);
  }
  return {
    pipeline,
    port: port => createExportingPort({ port, sink: pipeline, text: required.text }),
    // The fan-out keeps one destination's throw from the others, so the store's is reported.
    aiTraceSink: sink => createFanOutAiTraceSink(
      { sinks: [sink, createExportingAiTraceSink({ sink: pipeline, text: required.text })] },
      optional.onFailure === undefined ? {} : { onSinkError: optional.onFailure },
    ),
    crashImported: crash => sendImportedCrash(pipeline, required.text, crash),
  };
}

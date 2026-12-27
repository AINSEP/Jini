import { LOCAL_NATIVE_DESKTOP_CRASH_ROLE } from '@jini-ai/core/contracts/observability-module';
/** @file Export as the server part uses it: off until the settings say otherwise. */
import { createFanOutAiTraceSink, type AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import type {
  ImportedCrash, ObservabilityExporterFactory, ObservabilityExportSettings,
} from '@jini-ai/core/contracts/observability-module';
import { createExportingAiTraceSink } from './ai-sink.js';
import { keepTextStart, redactErrorText } from '@jini-ai/core/redaction';
import { groupIdOf, type ExportErrorText } from './error-text.js';
import { createExportPipeline, type ExportPipeline, type ExportPipelineDependencies } from './pipeline.js';
import { createExportingPort } from './port.js';
import { errorRecord } from './records.js';
import { InvalidObservabilityExportTarget } from './target.js';
import { describeTelemetryFailure } from '../../delivery.js';

export { InvalidObservabilityExportTarget } from './target.js';

export interface ServerExport {
  readonly pipeline: ExportPipeline;
  port(port: ObservabilityPort): ObservabilityPort;
  aiTraceSink(sink: AiTraceSink): AiTraceSink;
  /** A crash from an earlier launch, offered when the store imports it. */
  crashImported(crash: ImportedCrash): void;
}

function sendImportedCrash(pipeline: ExportPipeline, text: ExportErrorText, crash: ImportedCrash): void {
  if (crash.role === LOCAL_NATIVE_DESKTOP_CRASH_ROLE || pipeline.allowed() === undefined) return;
  const mask = (textValue: string | null, max: number) => textValue === null ? null
    : keepTextStart({ text: redactErrorText({ text: textValue }, text), max });
  const saved = text.saved();
  const base = { at: crash.at, appVersion: crash.appVersion, role: crash.role };
  pipeline.offer(errorRecord(base, {
    // The store says where it listed the crash. One that does not gets the rule with no code location.
    groupId: crash.groupId ?? groupIdOf({
      type: crash.errorType, code: crash.errorCode, operation: 'process.crash', locations: [],
    }),
    type: mask(crash.errorType, 128) ?? 'process_crash', code: crash.errorCode, origin: null,
    traceId: crash.traceId,
    // Saved stacks already contain the frames and linked types, without live error headers.
    message: saved ? mask(crash.message, 8_192) : null,
    stack: saved ? mask(crash.stack, 32_768) : null,
  }));
}

/** The host's reporter is best effort: neither its throw nor a rejected promise may stop the app or
 * reach a run. */
function reporterFor(onFailure: ((failure: { error: Error }) => void) | undefined): (thrown: unknown) => void {
  return thrown => {
    const error = thrown instanceof Error
      ? thrown : new Error('OBSERVABILITY_EXPORT_FAILED: the export could not take a record', { cause: thrown });
    // The executor runs at once, and turns a throw into a rejection that is dropped here.
    void new Promise(resolve => resolve(onFailure?.({ error }))).catch(() => {});
  };
}

/** The status shows this. A refusal of ours never repeats the address or a header value; anything a
 * factory threw might, so only its class is shown. */
function refusalReason(error: unknown): string {
  return error instanceof InvalidObservabilityExportTarget
    ? error.message : `The exporter could not be set up (${describeTelemetryFailure({ error }).errorClass}).`;
}

/** Settings refused at start-up leave export off, are reported and show in the status; the app still
 * starts. */
export function createServerExport(
  required: Omit<ExportPipelineDependencies, 'exporter'> & {
    readonly exporter: ObservabilityExporterFactory;
    readonly text: ExportErrorText;
  },
  optional: {
    readonly settings?: ObservabilityExportSettings | undefined;
    readonly onFailure?: ((failure: { error: Error }) => void) | undefined;
  } = {},
): ServerExport {
  const pipeline = createExportPipeline({ ...required, exactSecrets: required.text.exactSecrets });
  const report = reporterFor(optional.onFailure);
  try {
    if (optional.settings !== undefined) pipeline.apply(optional.settings);
  } catch (error) {
    pipeline.refused(refusalReason(error));
    report(error);
  }
  return {
    pipeline,
    port: port => createExportingPort({ port, sink: pipeline, text: required.text, onRecordingFailure: report }),
    // The store counts its own recording failures before fan-out; export has its own reporter.
    aiTraceSink: sink => createFanOutAiTraceSink(
      { sinks: [sink, createExportingAiTraceSink({ sink: pipeline, text: required.text })] },
      { onSinkError: report },
    ),
    crashImported: crash => sendImportedCrash(pipeline, required.text, crash),
  };
}

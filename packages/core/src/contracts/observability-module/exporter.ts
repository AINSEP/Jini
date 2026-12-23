/** @file The port for sending recorded data to an outside monitoring service: names and numbers
 * only, and nothing until a person sets it up. Draft, see `./index.ts`.
 *
 * No record here has a field for a message, prompt, reply, contact or address. A type cannot stop
 * someone writing such text into a name, so the module that builds these records must take names
 * from code and route patterns, never from user input. */
import type { AiTokenUsage } from '../ai-trace/index.js';
import type { AiCost } from './cost.js';
import type { ErrorOrigin } from './rows.js';
import type { ObservabilityProcessRole } from './signals.js';

/** Which AI details may leave. The host states every one; there is deliberately no default. */
export interface AiExportFields {
  readonly model: boolean;
  readonly toolNames: boolean;
  readonly tokens: boolean;
  readonly cost: boolean;
}

/** An absent field was not allowed by `AiExportFields`; `null` was allowed but is not known. */
export interface ExportedAiDetails {
  readonly provider?: string | null;
  readonly model?: string | null;
  readonly toolName?: string | null;
  readonly usage?: AiTokenUsage | null;
  /** Keeps its `source`, so an estimate still says so in the other service. */
  readonly cost?: AiCost | null;
}

/** What every exported record carries. */
export interface ExportedRecordBase {
  readonly at: number;
  readonly appVersion: string | null;
  readonly role: ObservabilityProcessRole | null;
}

/** One finished piece of work. Which AI ran it is in `ai`, only when allowed. */
export interface ExportedSpan extends ExportedRecordBase {
  readonly kind: 'span';
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string | null;
  /** As in `TraceTimingFilter.kinds`, for example `http.request`. */
  readonly operation: string;
  /** A route pattern, query name or job type. */
  readonly name: string;
  readonly durationMs: number;
  readonly outcome: string;
  readonly failed: boolean;
  readonly errorCode: string | null;
  readonly ai?: ExportedAiDetails;
}

export interface ExportedMetric extends ExportedRecordBase {
  readonly kind: 'metric';
  readonly name: string;
  readonly type: 'counter' | 'gauge' | 'histogram';
  readonly value: number;
  readonly unit: string | null;
}

/** An error without its message or stack, whatever the store keeps. */
export interface ExportedError extends ExportedRecordBase {
  readonly kind: 'error';
  readonly groupId: string;
  readonly origin: ErrorOrigin;
  readonly type: string;
  readonly code: string | null;
  readonly traceId: string | null;
}

/** How many log lines of a level were written. The lines themselves have no field here. */
export interface ExportedLogCount extends ExportedRecordBase {
  readonly kind: 'log_count';
  readonly level: string;
  readonly count: number;
}

export type ExportedRecord = ExportedSpan | ExportedMetric | ExportedError | ExportedLogCount;

/** Where to send. A credential is named, never carried, so settings can be shown and saved. */
export interface ObservabilityExportTarget {
  readonly endpoint: string;
  /** The host's own name for a stored secret. `null` when the service needs none. */
  readonly credentialRef: string | null;
}

/** Absent settings and `enabled: false` both mean that nothing is sent. */
export type ObservabilityExportSettings =
  | { readonly enabled: false }
  | {
    readonly enabled: true;
    readonly target: ObservabilityExportTarget;
    readonly kinds: readonly ExportedRecord['kind'][];
    readonly aiFields: AiExportFields;
  };

/** The last attempt, without the service's own text. Matches the delivery reports adapters give. */
export interface ObservabilityExportAttempt {
  readonly outcome: 'ok' | 'failed';
  /** ISO time. */
  readonly at: string;
  readonly host: string;
  readonly errorClass?: string;
  readonly statusCode?: number;
}

export interface ObservabilityExportStatus {
  readonly providerId: string;
  readonly enabled: boolean;
  /** `null` before the first attempt. */
  readonly lastExport: ObservabilityExportAttempt | null;
  /** Records dropped because the service was slow or away. */
  readonly dropped: number;
}

/** Implemented once per outside service, and passed in by the host. */
export interface ObservabilityExporter {
  readonly providerId: string;
  /** Rejects when the service did not accept the batch; the caller decides about trying again. */
  export(batch: readonly ExportedRecord[]): Promise<void>;
  shutdown(): Promise<void>;
}

/** Makes an exporter for a target. `resolveCredential` reads the secret at the moment of use. */
export type ObservabilityExporterFactory = (required: {
  readonly target: ObservabilityExportTarget;
  readonly resolveCredential: (ref: string) => Promise<string | undefined>;
}) => ObservabilityExporter;

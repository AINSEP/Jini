import type { RecordedOutcome } from './outcome.js';
/** @file The port for sending recorded data to an outside monitoring service: names and numbers
 * and, for errors, masked error text, and nothing until a person sets it up. Draft, see `./index.ts`.
 *
 * No record here has a field for a prompt, reply, contact, address or cost. An error carries its
 * message and stack after `redactErrorText`: keys, email addresses, phone numbers and home folder
 * paths are masked, but user input that a library quotes inside its own error message is still sent.
 * A type cannot stop someone writing text into a name, so the module that builds these records must
 * take names from code and route patterns, never from user input. */
import type { FailureFacts } from '../observability.js';
import type { AiTokenUsage } from '../ai-trace/index.js';
import type { ErrorOrigin } from './rows.js';
import type { ObservabilityProcessRole } from './signals.js';

/** Which AI details may leave. The host states every one; there is deliberately no default. */
export interface AiExportFields {
  /** The provider and the model. */
  readonly model: boolean;
  readonly toolNames: boolean;
  readonly tokens: boolean;
}

/** An absent field was not allowed by `AiExportFields`; `null` was allowed but is not known. */
export interface ExportedAiDetails {
  readonly provider?: string | null;
  readonly model?: string | null;
  readonly toolName?: string | null;
  readonly usage?: AiTokenUsage | null;
}

/** What every exported record carries. */
export interface ExportedRecordBase {
  /** When a span started, so its end is `at + durationMs`; when a metric was measured; when an error
   * happened. */
  readonly at: number;
  readonly appVersion: string | null;
  readonly role: ObservabilityProcessRole | null;
}

/** One finished piece of work. */
export interface ExportedSpan extends ExportedRecordBase, Partial<RecordedOutcome> {
  readonly kind: 'span';
  readonly traceId: string;
  readonly spanId: string;
  readonly parentSpanId: string | null;
  /** As in `TraceTimingFilter.kinds`, for example `http.request`. */
  readonly operation: string;
  /** A route pattern, query name or job type. A tool's or model's name only when `AiExportFields`
   * allows it; otherwise `operation` again. */
  readonly name: string;
  readonly durationMs: number;
  readonly outcome: string;
  readonly failed: boolean;
  readonly errorCode: string | null;
  /** A server request's database work, when the host measured it. Numbers only. */
  readonly dbCalls?: number;
  readonly dbTimeMs?: number;
  /** A failed model turn, tool call or agent run: its error text, masked, at most 8,192 characters.
   * Absent while the app saves no error text, or there is none. */
  readonly errorMessage?: string;
  /** Which agent or command-line tool ran it. Present on all AI work, whatever `AiExportFields` says. */
  readonly agentId?: string;
  readonly ai?: ExportedAiDetails;
}

/** Everything a metric can be split by, besides the version and role every record has. The list is
 * closed: an exporter copies these fields by name and never passes on others. Values are names from
 * code. No ids of runs, traces or people, which would also make a new series each. */
export interface ExportedMetricDimensions {
  readonly agentId?: string;
  /** Only when `AiExportFields.model` allows it, as for `model`. */
  readonly provider?: string;
  readonly model?: string;
  /** Only when `AiExportFields.toolNames` allows it. */
  readonly toolName?: string;
  readonly operation?: string;
  /** A route pattern. */
  readonly route?: string;
  readonly jobName?: string;
  readonly outcome?: string;
  readonly origin?: ErrorOrigin;
}

/** Token metrics are sent only when `AiExportFields` allows them. */
export interface ExportedMetric extends ExportedRecordBase {
  readonly kind: 'metric';
  readonly name: string;
  readonly type: 'counter' | 'gauge' | 'histogram';
  readonly value: number;
  readonly unit: string | null;
  readonly dimensions?: ExportedMetricDimensions;
}

/** An error. Its text is masked by the same rules, homes and exact secrets as the saved copy. */
export interface ExportedError extends ExportedRecordBase {
  readonly kind: 'error';
  /** The group the saved copy is listed under, as `ErrorGroupRow.groupId`. */
  readonly groupId: string;
  readonly origin: ErrorOrigin | null;
  readonly type: string;
  readonly code: string | null;
  readonly traceId: string | null;
  /** Masked, at most 8,192 characters. `null` when the app saves no error text, or there is none. */
  readonly message: string | null;
  /** Masked, at most 32,768 characters. `null` with the same cases as `message`. */
  readonly stack: string | null;
}

export type ExportedRecord = ExportedSpan | ExportedMetric | ExportedError;

/** A header's plain value, or the host's name for a stored secret that becomes the value. */
export type ObservabilityExportHeader = { readonly value: string } | { readonly credentialRef: string };

/** Where to send. A credential is named, never carried, so settings can be shown and saved: no read of
 * them can give a secret back. The secret itself comes only from the factory's `resolveCredential`. */
export interface ObservabilityExportTarget {
  /** An address with a user name, password, query string or fragment is refused before the factory is
   * called, and the error does not repeat the address. `http://` is allowed only for localhost,
   * 127.0.0.1 and [::1]; anywhere else it must be `https://`. A secret in the path cannot be
   * recognised, so a service that puts one there must take it through `credentialRef`. */
  readonly endpoint: string;
  /** Extra headers by name. A header names a stored secret (`credentialRef`). Only `accept`,
   * `content-type`, `user-agent`, `x-axiom-dataset`, `x-honeycomb-dataset` and `x-scope-orgid` may
   * hold a plain `value`, because services sign in with header names of their own. */
  readonly headers?: Readonly<Record<string, ObservabilityExportHeader>>;
  /** The service's own settings that are not secret, such as a user name or a data set. The factory
   * refuses a name it does not know, so a secret cannot be saved here by mistake. */
  readonly options?: Readonly<Record<string, string>>;
  /** The host's own name for a stored secret. `null` when the service needs none. A name the masking
   * rules would change is refused, so a pasted key is not saved as a name. */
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
  /** Records that never reached the service: it was slow or away, or the export settings changed
   * before they were sent. */
  readonly dropped: number;
  /** Recorded causes and the time of the latest loss. */
  readonly dropFailure?: FailureFacts;
  /** Why the settings given at start-up were refused. Absent once settings are accepted. */
  readonly refused?: string;
}

/** Implemented once per outside service, and passed in by the host. */
export interface ObservabilityExporter {
  readonly providerId: string;
  /** Rejects when the service did not accept the batch; the caller decides about trying again. */
  export(batch: readonly ExportedRecord[]): Promise<void>;
  shutdown(): Promise<void>;
}

/** Makes an exporter for a target, or throws when the target is refused. `resolveCredential` reads a
 * secret at the moment of use; it is never logged, reported in a status or put in an error. */
export type ObservabilityExporterFactory = (required: {
  readonly target: ObservabilityExportTarget;
  readonly resolveCredential: (ref: string) => Promise<string | undefined>;
}) => ObservabilityExporter;

import type { TraceTimingExample, TraceTimingsReport } from "@jini-ai/core/contracts/observability";

/** Mirrors provider selection and delivery evidence, flattened for the wire the same way
 *  {@link AdminDeploymentOverview} flattens its own source config.
 *  `serviceName` is `null` whenever `enabled` is `false` — there is no service name to report for
 *  a port that never loads the OTel SDK. Deliberately does NOT carry the OTLP endpoint itself: that
 *  can embed a credential. Delivery evidence exposes only a hostname, fixed error class and HTTP
 *  status so an enabled port cannot be mistaken for proof that an export succeeded. */
export interface AdminObservabilityStatus {
  enabled: boolean;
  serviceName: string | null;
  canSendTestError?: boolean;
  providers?: { providerId: string; exportEnabled?: boolean; lastExport: AdminTelemetryDeliveryStatus | null; lastShutdown: AdminTelemetryDeliveryStatus | null }[];
}
/** Sanitized delivery DTO from the server; status carries no destination path or credential. */
interface AdminTelemetryDeliveryStatus {
  phase: "export" | "shutdown";
  outcome: "ok" | "failed";
  host: string;
  at: string;
  errorClass?: string;
  statusCode?: number;
}
export interface AdminTelemetryTestResult {
  providers: { providerId: string; signals: ("error" | "span" | "analytics" | "metric")[] }[];
}

/** `GET .../system/timings`: `recording` is false when the server keeps no trace store. */
export interface AdminTimings extends TraceTimingsReport {
  recording: boolean;
}

/** `GET .../system/timings/examples`. */
export interface AdminTimingExamples {
  examples: readonly TraceTimingExample[];
}

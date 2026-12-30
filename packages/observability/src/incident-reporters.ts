import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import { createErrorCatalog } from "@jini-ai/core/errors/catalog";
import { mintToolErrorId } from "@jini-ai/core/errors/error-id";
import { createErrorReporter, type ActionFailureReporter, type ErrorReporter, type ErrorReporterOptions } from "@jini-ai/core/errors/reporter";
import { createConsoleLogger } from "@jini-ai/core/primitives";

function webRandomHex({ bytes }: { bytes: number }): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), byte => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * An incident reporter that keeps everything local: it mints the error ID, writes the redacted
 * record to the console and reports nothing to telemetry. For a process that cannot rely on another
 * to record its failures, such as a desktop renderer whose IPC is what failed.
 */
export function createLocalIncidentReporter(
  { prefix }: { prefix: string },
  { redaction, randomHex = webRandomHex }: {
    redaction?: ErrorReporterOptions["redaction"]; randomHex?: (required: { bytes: number }) => string;
  } = {},
): ErrorReporter {
  const logger = createConsoleLogger({ prefix });
  // The reporter requires version strings; this process has none to state, so the record omits them.
  const withoutVersions = (level: "warn" | "error"): typeof logger.warn => (required, { meta, ...options } = {}) => {
    const { appVersion: _app, jiniVersion: _jini, ...diagnosticMeta } = meta ?? {};
    logger[level](required, { ...options, meta: diagnosticMeta });
  };
  return createErrorReporter({
    ids: { newId: () => mintToolErrorId({ randomHex }) },
    clock: { nowMs: () => Date.now() },
    logger: { warn: withoutVersions("warn"), error: withoutVersions("error") },
    catalog: createErrorCatalog({ sentences: [], scopes: [] }),
    versions: { app: "", jini: "" },
    observability: createNoopObservabilityPort({}),
  }, redaction ? { redaction } : {});
}

type IncidentRecorder = Pick<ErrorReporter, "record">;

/**
 * `record` and `describe` ports for bindings made at module load, before the process has its
 * reporter. Each call goes to the reporter bound at the time of the failure and throws while none is
 * bound. A host may bind a record-only reporter; `describe` then throws.
 */
export function createForwardingIncidentReporter(_required: Record<string, never> = {}): IncidentRecorder & Pick<ErrorReporter, "describe"> & {
  /** Returns the previous reporter, so a test can restore it. */
  bind(required: { reporter: ActionFailureReporter | undefined }): ActionFailureReporter | undefined;
} {
  let bound: ActionFailureReporter | undefined;
  const current = (): ActionFailureReporter => {
    if (!bound) throw new Error("No incident reporter is bound for this process.");
    return bound;
  };
  return {
    bind({ reporter }) {
      const previous = bound;
      bound = reporter;
      return previous;
    },
    record(input, options) {
      return current().record(input, options);
    },
    describe(input, options) {
      const reporter = current();
      if (!reporter.describe) throw new Error("The bound incident reporter cannot describe failures.");
      return reporter.describe(input, options);
    },
  };
}

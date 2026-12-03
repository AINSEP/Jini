import { recordFailureReference, type ErrorReporter } from "@jini-ai/core/errors/reporter";
/**
 * Where a directory-rollback failure is written. The host binds its own log sink (for a server,
 * its console) and owns how the failure is formatted for the log; this module writes to no console.
 * Earlier versions handed the sink the raw `error`, so the host decided what is safe to log.
 * The sink now receives fixed copy and a reference. The reporter records the cause.
 */
type DirectoryRollbackLogSink = (required: { message: string; error: unknown }) => void;

/**
 * Builds the `onRollbackError` callback `unhideIfRemoveThrows` (`../adapters/directory.node.ts`)
 * calls when un-hiding a directory after a failed removal itself fails. Previously the error reached the sink
 * unformatted: the host's sink had to redact it (e.g. through its error-for-log describer) before it
 * wrote, so a rollback failure never logs a raw error object (and whatever secrets its fields carry).
 * The shared reporter now owns that redaction. The log gets the same fixed reference.
 *
 * @complexity O(1) per report.
 */
export function createDirectoryRollbackReporter(
  { log }: { log: DirectoryRollbackLogSink },
  { reporter }: { reporter?: Pick<ErrorReporter, "record"> } = {},
): (required: { error: unknown }) => void {
  return ({ error }) => {
    const reference = recordFailureReference({ error, operation: "trash.remove", step: "Unhide directory" }, { reporter });
    log({ message: `[trash] Could not unhide the directory after a failed removal. (error ${reference})`, error: reference });
  };
}

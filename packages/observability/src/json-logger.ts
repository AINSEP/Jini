import { describeErrorForLog, describeErrorParts } from "@jini-ai/core/model-facing-tool-errors";
import { describeLogMeta, type LogDiagnosticRecord, type LogDiagnosticsSink, type Logger } from "@jini-ai/core/primitives";

/** One record as the JSON line `createJsonConsoleLogger` prints. The error is reduced to its class,
 * code and cause, never its message. */
export function formatJsonLogRecord(
  { event, level, message, meta, error }: LogDiagnosticRecord & { event: string },
  _optional: Record<string, never> = {},
): string {
  const safeMeta = meta === undefined ? undefined : describeLogMeta({ meta });
  const failure = error === undefined ? undefined : describeErrorForLog({ err: error });
  const errorCode = describeErrorParts({ err: error }).code ?? null;
  return JSON.stringify({ level, event, errorCode, message, meta: safeMeta, error: failure });
}

/** A JSON-lines console sink for the shared `Logger` port. `diagnostics` receives each original
 * record, unreduced: give it only a private sink. */
export function createJsonConsoleLogger(
  { event }: { event: string },
  { prefix = "", diagnostics }: { prefix?: string; diagnostics?: LogDiagnosticsSink } = {},
): Logger {
  const write = (level: LogDiagnosticRecord["level"]): Logger["info"] =>
    ({ message }, optional = {}) => {
      const line = prefix ? `${prefix} ${message}` : message;
      console[level](formatJsonLogRecord({ event, level, message: line, ...optional }));
      // The console record is already written. A failing sink must not replace it or the caller's result.
      try {
        diagnostics?.({ level, message: line, ...optional });
      } catch (sinkError) {
        console.error(formatJsonLogRecord({
          level: "error", event: "diagnostics.sink", message: "Diagnostics sink failed", error: sinkError,
        }));
      }
    };
  return { info: write("info"), warn: write("warn"), error: write("error") };
}

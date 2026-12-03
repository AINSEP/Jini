import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import { createConsoleLogger, type Logger } from "@jini-ai/core/primitives";
import type { DatabaseSnapshotResult } from "./sources.js";

export interface BackupDiagnostics {
  reporter?: Pick<ErrorReporter, "record">;
  logger?: Pick<Logger, "error">;
}

export function reportBackupFailure({ failure, message, diagnostics }: { failure: unknown; message: string; diagnostics: BackupDiagnostics }): void {
  const copy = recordFailureCopy({ error: failure, message, operation: "site.backup", step: "Read backup files" }, { reporter: diagnostics.reporter });
  try { (diagnostics.logger ?? createConsoleLogger({ prefix: "[site-backup]" })).error({ message: copy }); } catch { /* Keep backup cleanup best effort. */ }
}

export function snapshotFailure({ failure, message, diagnostics }: { failure: unknown; message: string; diagnostics: BackupDiagnostics }): DatabaseSnapshotResult {
  const copy = recordFailureCopy({ error: failure, message, operation: "site.backup", step: "Snapshot site database" }, { reporter: diagnostics.reporter });
  return { ok: false, message: copy, logDetail: copy };
}

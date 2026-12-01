/** SQLite connection policy and restore operations; inject the consumer's opener. */
export { openSqliteConnection } from "./open.js";
export { SqliteDbOpsAdapter, type SqliteDbOpsAdapterDeps } from "./db-ops.js";
export { DatabaseDiskSpaceError, selectDatabaseCopiesToPrune, type DatabaseCopy } from "./backup-policy.js";

export { COMPACTION_MESSAGES, compactionRecoveryCopyPath, convertToIncrementalVacuum, incrementalVacuumStep } from "./compaction.js";
export { inspectSqliteDatabase, verifySqliteIntegrity } from "./inspect.js";
export { assertSqliteStopped, inspectStoppedSqlite, type StoppedSqliteOpener } from "./stopped.js";
export type { DaemonDbTableInfo, DaemonDbStatusReport, DbIntegrityIssueKind, DbIntegrityIssue, DbIntegrityReport, VerifyDbOptions } from "./inspect.js";

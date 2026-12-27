/** @agent-note Library-neutral types and pure row/value helpers only. Kernels, drivers, `sql`-built helpers and the
 * migration runner live in the host's storage package (`@jini-ai/db`). Never import a query library or driver here. */
export * from "./storage/kernel.js";
export * from "./storage/values.js";
export * from "./storage/rows.js";
export type * from "./storage/sqlite.js";
export type * from "./storage/migration.js";
export type * from "./storage/cleanup-preview.js";
export type * from "./storage/sqlite-compaction.js";

export { observeNativeSqlite, isObservedSqlite, sqliteQueryObserver, observeSqliteRows, type NativeSqliteObservability,
  type SqliteQueryObserver } from "./storage/sqlite-observability.js";
export { sqliteQueryLabel, sqliteObservedQueryLabel, type SqliteQueryLabel } from "./storage/sqlite-query-label.js";

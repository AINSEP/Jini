import type { SqliteReadableTable } from "../sql-query/index.js";
import type { SqliteWriteEffect } from "./effects.js";
import type { SqliteSnapshotOptions } from "./snapshots.js";

export interface SqliteWritePreview {
  readonly before: string;
  readonly binding: string;
  readonly effect: SqliteWriteEffect;
}

export interface SqliteRestorePreview {
  readonly snapshot: string;
  readonly current: string;
}

export interface SqliteMutationOptions {
  readonly writable: readonly SqliteReadableTable[];
  readonly readable: readonly SqliteReadableTable[];
  readonly protectedTables: readonly string[];
  readonly exactSecrets: readonly string[];
  readonly foreignKeys: boolean;
  readonly maxRows: number;
}

export type SqliteWriteRequest = SqliteSnapshotOptions & (
  | (SqliteMutationOptions & { action: "preview"; sql: string })
  | (SqliteMutationOptions & { action: "write"; sql: string; snapshotId: string; preview: SqliteWritePreview })
  | { action: "preview-restore"; targetId: string }
  | { action: "restore"; targetId: string; snapshotId: string; preview: SqliteRestorePreview }
);

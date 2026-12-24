import type { SqliteTraceDatabase, SqliteTraceTags } from './contract.js';
import { maskLinkedEvidence } from './evidence-masking.js';
import { scopeValues } from './scope.js';

export const PENDING_EVIDENCE = 'trace_pending_masks';

const MASKING_CLOSE_BUDGET_MS = 2_000;

/** All report scans and recovery share the deadline of the store's first close. */
export function createMaskingShutdown(now: () => number = () => performance.now()) {
  let deadline: number | undefined;
  return {
    begin: () => { deadline ??= now() + MASKING_CLOSE_BUDGET_MS; },
    isOpen: () => deadline === undefined,
    canMask: () => deadline === undefined || now() < deadline,
  };
}

export async function markPendingEvidence(db: SqliteTraceDatabase, id: string, tags: SqliteTraceTags, traceId: string): Promise<void> {
  // The marker names a trace and the work item. Report secrets are never saved in it.
  await db.exec({ sql: `CREATE TABLE IF NOT EXISTS ${PENDING_EVIDENCE} (
    id TEXT PRIMARY KEY, app TEXT NOT NULL, scenario TEXT NOT NULL, "commit" TEXT NOT NULL, trace_id TEXT NOT NULL
  ) STRICT` });
  await db.exec({ sql: `CREATE INDEX IF NOT EXISTS pending_masks_by_trace
    ON ${PENDING_EVIDENCE} (app, scenario, "commit", trace_id)` });
  await db.run({ sql: `INSERT INTO ${PENDING_EVIDENCE} (id, app, scenario, "commit", trace_id) VALUES (?, ?, ?, ?, ?)`,
    params: [id, ...scopeValues(tags), traceId] });
}

export async function removePendingEvidence(db: SqliteTraceDatabase, id: string): Promise<void> {
  await db.run({ sql: `DELETE FROM ${PENDING_EVIDENCE} WHERE id = ?`, params: [id] });
}

export const pendingTableSql = `SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '${PENDING_EVIDENCE}'`;

export async function recoverPendingEvidence(db: SqliteTraceDatabase, keepGoing: () => boolean): Promise<void> {
  if (!keepGoing() || (await db.query({ sql: pendingTableSql })).length === 0) return;
  // Opening owns this connection. No report secrets survive a close, so recovery clears
  // the text rather than guessing which substrings were meant to be redacted.
  const transaction = async (work: () => Promise<void>) => db.transaction({ work });
  while (keepGoing()) {
    const [row] = await db.query({ sql: `SELECT id, app, scenario, "commit", trace_id FROM ${PENDING_EVIDENCE} LIMIT 1` });
    if (!row) return;
    const tags = { app: String(row.app), scenario: String(row.scenario), commit: String(row.commit) };
    const complete = await maskLinkedEvidence(db, { traceId: String(row.trace_id), tags }, { transaction, keepGoing });
    if (!complete) return;
    await removePendingEvidence(db, String(row.id));
  }
}

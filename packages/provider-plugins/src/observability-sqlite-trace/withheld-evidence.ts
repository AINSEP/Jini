import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { SqliteTraceDatabase, SqliteTraceTags } from './contract.js';
import { type EvidenceRule, maskStatement, TEXT_COLUMNS } from './evidence-masking.js';
import { evidenceBudget, maskStoredTrace } from './stored-evidence.js';
import { SAME_TAGS, scopeValues } from './scope.js';
import type { Statement } from './statements.js';

import { tableNames } from './signal-tables.js';
import { WITHHELD } from './withheld-schema.js';
// Keep the key out of SQLite. A different process, a legacy token, or a damaged rule must withhold
// text when it cannot authenticate the rule. The immutable key is shared by stores in this process.
const RULE_KEY = randomBytes(32).toString('hex');
const RULE_PREFIX = 'v1:';
const MAX_RULE_BYTES = 64 * 1024;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/** Its lifetime is one write transaction. A subsequent batch must ask SQLite again. */
export type TraceOwners = Map<string, EvidenceRule>;

function sealRule(secrets: readonly string[], scope: string): string | null {
  const text = JSON.stringify(secrets);
  if (Buffer.byteLength(text) > MAX_RULE_BYTES) return null;
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(RULE_KEY, 'hex'), nonce);
  cipher.setAAD(Buffer.from(scope));
  const sealed = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return RULE_PREFIX + Buffer.concat([nonce, cipher.getAuthTag(), sealed]).toString('base64');
}

function openRule(token: unknown, scope: string): EvidenceRule {
  if (typeof token !== 'string' || !token.startsWith(RULE_PREFIX) || token.length > MAX_RULE_BYTES * 2) return null;
  try {
    const bytes = Buffer.from(token.slice(RULE_PREFIX.length), 'base64');
    const decipher = createDecipheriv('aes-256-gcm', Buffer.from(RULE_KEY, 'hex'), bytes.subarray(0, NONCE_BYTES));
    decipher.setAAD(Buffer.from(scope));
    decipher.setAuthTag(bytes.subarray(NONCE_BYTES, NONCE_BYTES + TAG_BYTES));
    const text = Buffer.concat([decipher.update(bytes.subarray(NONCE_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8');
    return JSON.parse(text) as string[];
  } catch {
    return null;
  }
}

// Capture the last existing row of each table under the same write lock as the report.
// A null owner keeps older readers conservative until the backlog has been swept.
async function boundaries(db: SqliteTraceDatabase, pending: boolean) {
  const present = pending ? await tableNames(db) : new Set<string>();
  const tables = Object.keys(TEXT_COLUMNS);
  const values = tables.map(table => present.has(table) ? `coalesce((SELECT max(rowid) FROM ${table}), 0)` : '0');
  const columns = tables.map(table => 'through_' + table);
  return { columns: columns.join(', '), values: values.join(', '),
    changes: columns.map(name => `${name} = excluded.${name}`).join(', ') };
}

function storedRule(row: { owner_token?: unknown; pending_rule?: unknown }, scope: string) {
  const pending = row.pending_rule instanceof Uint8Array ? RULE_PREFIX + Buffer.from(row.pending_rule).toString('base64') : null;
  return openRule(row.owner_token ?? pending, scope);
}

export function createEvidenceMasking(tags: SqliteTraceTags) {
  const scope = (traceId: string) => JSON.stringify([...scopeValues(tags), traceId]);

  async function rule(db: SqliteTraceDatabase, cache: TraceOwners, traceId: string | null | undefined): Promise<EvidenceRule> {
    if (traceId == null) return undefined;
    if (cache.has(traceId)) return cache.get(traceId);
    const [row] = await db.query({
      sql: `SELECT owner_token, pending_rule FROM ${WITHHELD} WHERE ${SAME_TAGS} AND trace_id = ?`,
      params: [...scopeValues(tags), traceId],
    });
    const active = row === undefined ? undefined : storedRule(row, scope(traceId));
    cache.set(traceId, active);
    return active;
  }

  /**
   * The former in-memory marker update:
   * Returns what to run once the transaction has committed, so a report that rolls back covers nothing.
   * SQLite now records the rule in the same transaction as the evidence.
   */
  async function withhold(db: SqliteTraceDatabase, cache: TraceOwners, traceId: string, secrets: readonly string[], budget: ReturnType<typeof evidenceBudget>): Promise<void> {
    // A report that waited behind many others may have lost its place. Without it, its own row would be blank.
    // Reading the committed rule here removes that dependency on a queued report's cache entry.
    const prior = await rule(db, cache, traceId);
    if (prior === null) {
      // A new secret after a restart must hide even the previously safe suffix.
      await db.run({ sql: `UPDATE ${WITHHELD} SET pending_rule = NULL, sweep_table = 0, sweep_rowid = NULL
        WHERE ${SAME_TAGS} AND trace_id = ? AND pending_rule IS NOT NULL`, params: [...scopeValues(tags), traceId] });
      return;
    }
    // Secrets that a committed report has already removed from this trace's saved evidence.
    // Those are in prior, so only new ones can require another scan.
    const additions = [...new Set(secrets.filter(secret => !prior?.includes(secret)))];
    // Every row saved since then was masked or blanked on its way in. Measuring the trace again could
    // only withhold a long one that is already clean.
    if (additions.length === 0) return;
    const combined = [...(prior ?? []), ...additions];
    const token = sealRule(combined, scope(traceId));
    const next = token !== null && await maskStoredTrace(db, tags, traceId, combined, budget) ? token : null;
    const pending = next === null && token !== null ? Buffer.from(token.slice(RULE_PREFIX.length), 'base64') : null;
    const fence = await boundaries(db, pending !== null);
    await db.run({
      sql: `INSERT INTO ${WITHHELD} (app, scenario, "commit", trace_id, owner_token, created_at, pending_rule, ${fence.columns})
        VALUES (?, ?, ?, ?, ?, ?, ?, ${fence.values}) ON CONFLICT (app, scenario, "commit", trace_id) DO UPDATE SET
        owner_token = excluded.owner_token, created_at = excluded.created_at, pending_rule = excluded.pending_rule,
        sweep_table = 0, sweep_rowid = NULL, ${fence.changes}`,
      params: [...scopeValues(tags), traceId, next, Date.now(), pending],
    });
    cache.set(traceId, token === null ? null : combined);
  }

  return { rule, withhold };
}

export async function writeEvidence(db: SqliteTraceDatabase, statements: readonly Statement[], rule: EvidenceRule) {
  for (const statement of statements) await db.run(maskStatement(statement, rule));
}

export function combineRules(left: EvidenceRule, right: EvidenceRule): EvidenceRule {
  if (left === null || right === null) return null;
  return left && right ? [...left, ...right] : left ?? right;
}

export function traceOf(row: { trace_id?: unknown } | undefined): string | undefined {
  return typeof row?.trace_id === 'string' ? row.trace_id : undefined;
}

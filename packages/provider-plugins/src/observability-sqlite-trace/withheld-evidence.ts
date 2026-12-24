import { randomUUID } from 'node:crypto';
import type { SqliteTraceDatabase, SqliteTraceTags } from './contract.js';
import { type EvidenceRule, maskStatement } from './evidence-masking.js';
import { evidenceBudget, maskStoredTrace } from './stored-evidence.js';
import { SAME_TAGS, scopeValues } from './scope.js';
import type { Statement } from './statements.js';

import { WITHHELD } from './withheld-schema.js';
const TRACE_LIMIT = 128;

export interface EvidenceOwner {
  readonly token: string;
  readonly secrets: readonly string[];
  /** Secrets that a committed report has already removed from this trace's saved evidence. */
  readonly applied: Set<string>;
}

/** Its lifetime is one write transaction. A subsequent batch must ask SQLite again. */
export type TraceOwners = Map<string, string | null | undefined>;

function keep(owners: Map<string, EvidenceOwner>, traceId: string, owner: EvidenceOwner): void {
  owners.delete(traceId);
  owners.set(traceId, owner);
  if (owners.size > TRACE_LIMIT) owners.delete(owners.keys().next().value!);
}

function remembered(owners: Map<string, EvidenceOwner>, traceId: string, secrets: readonly string[]): EvidenceOwner {
  const previous = owners.get(traceId);
  const combined = [...new Set([...(previous?.secrets ?? []), ...secrets])];
  const owner = { token: previous?.token ?? randomUUID(), secrets: combined, applied: previous?.applied ?? new Set<string>() };
  keep(owners, traceId, owner);
  return owner;
}

async function storedOwner(db: SqliteTraceDatabase, cache: TraceOwners, tags: SqliteTraceTags, traceId: string) {
  if (cache.has(traceId)) return cache.get(traceId);
  const [row] = await db.query({
    sql: `SELECT owner_token FROM ${WITHHELD} WHERE ${SAME_TAGS} AND trace_id = ?`,
    params: [...scopeValues(tags), traceId],
  });
  const token = row?.owner_token as string | null | undefined;
  cache.set(traceId, token);
  return token;
}

export function createEvidenceMasking(tags: SqliteTraceTags) {
  const owners = new Map<string, EvidenceOwner>();

  async function rule(db: SqliteTraceDatabase, cache: TraceOwners, traceId: string | null | undefined): Promise<EvidenceRule> {
    if (traceId == null) return undefined;
    const token = await storedOwner(db, cache, tags, traceId);
    if (token === undefined) return undefined;
    const owner = owners.get(traceId);
    return owner !== undefined && owner.token === token ? owner.secrets : null;
  }

  /** Returns what to run once the transaction has committed, so a report that rolls back covers nothing. */
  async function withhold(db: SqliteTraceDatabase, cache: TraceOwners, traceId: string, accepted: EvidenceOwner, budget: ReturnType<typeof evidenceBudget>): Promise<(() => void) | undefined> {
    const token = await storedOwner(db, cache, tags, traceId);
    const current = owners.get(traceId);
    const owner = current?.token === accepted.token ? current : accepted;
    const { secrets, applied } = owner;
    const canMask = token === undefined || token === owner.token;
    // A report that waited behind many others may have lost its place. Without it, its own row would be blank.
    if (canMask && current === undefined) keep(owners, traceId, owner);
    // Every row saved since then was masked or blanked on its way in. Measuring the trace again could
    // only withhold a long one that is already clean.
    if (token === owner.token && secrets.every(secret => applied.has(secret))) return undefined;
    const next = canMask && await maskStoredTrace(db, tags, traceId, secrets, budget) ? owner.token : null;
    await db.run({
      sql: `INSERT INTO ${WITHHELD} (app, scenario, "commit", trace_id, owner_token, created_at)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (app, scenario, "commit", trace_id) DO UPDATE SET
        owner_token = excluded.owner_token, created_at = excluded.created_at`,
      params: [...scopeValues(tags), traceId, next, Date.now()],
    });
    cache.set(traceId, next);
    return () => { for (const secret of secrets) applied.add(secret); };
  }

  return { rule, withhold, remember: (id: string, secrets: readonly string[]) => remembered(owners, id, secrets) };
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

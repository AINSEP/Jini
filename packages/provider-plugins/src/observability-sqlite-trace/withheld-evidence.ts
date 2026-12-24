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
}

/** Its lifetime is one write transaction. A subsequent batch must ask SQLite again. */
export type TraceOwners = Map<string, string | null | undefined>;

function remembered(owners: Map<string, EvidenceOwner>, traceId: string, secrets: readonly string[]): EvidenceOwner {
  const previous = owners.get(traceId);
  const combined = [...new Set([...(previous?.secrets ?? []), ...secrets])];
  owners.delete(traceId);
  const owner = { token: previous?.token ?? randomUUID(), secrets: combined };
  owners.set(traceId, owner);
  if (owners.size > TRACE_LIMIT) owners.delete(owners.keys().next().value!);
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

  async function withhold(db: SqliteTraceDatabase, cache: TraceOwners, traceId: string, accepted: EvidenceOwner, budget: ReturnType<typeof evidenceBudget>): Promise<void> {
    const token = await storedOwner(db, cache, tags, traceId);
    const current = owners.get(traceId);
    const owner = current?.token === accepted.token ? current : accepted;
    const canMask = token === undefined || token === owner.token;
    const next = canMask && await maskStoredTrace(db, tags, traceId, owner.secrets, budget) ? owner.token : null;
    await db.run({
      sql: `INSERT INTO ${WITHHELD} (app, scenario, "commit", trace_id, owner_token, created_at)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (app, scenario, "commit", trace_id) DO UPDATE SET
        owner_token = excluded.owner_token, created_at = excluded.created_at`,
      params: [...scopeValues(tags), traceId, next, Date.now()],
    });
    cache.set(traceId, next);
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

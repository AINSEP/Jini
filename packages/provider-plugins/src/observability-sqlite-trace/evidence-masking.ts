import { setImmediate } from 'node:timers/promises';
import { redactSecrets, redactValue } from '@jini-ai/core/redaction';
import type { SqliteTraceDatabase, SqliteTraceRow, SqliteTraceTags, SqlValue } from './contract.js';
import { errorGroup } from './error-group.js';
import { SAME_TAGS, scopeValues } from './scope.js';

const TRACE_LIMIT = 128;
const BATCH_SIZE = 64;

// Descriptive evidence that is linked to a trace. Run timings and resource samples add measurements
// and join IDs only. Launches, crashes, counters, freezes, startup steps, page paints and process
// samples lack a trace link. Fixed state labels and the protected join keys remain usable.
const TEXT_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  spans: ['name', 'outcome', 'attributes', 'error_type', 'error_message'],
  errors: ['operation', 'label', 'code', 'message', 'stack', 'details', 'attributes', 'diagnostic_message'],
  runs: ['agent_id', 'provider', 'model', 'input_text', 'error_message', 'diagnostic_message', 'error_code', 'tags'],
  turns: ['model', 'input_text', 'output_text', 'reasoning_text', 'error_message', 'diagnostic_message', 'error_code', 'stop_reason', 'cost_source'],
  tool_calls: ['name', 'input_text', 'output_text', 'diagnostic_message', 'error_class', 'failure_stage', 'bridge_tool_use_id', 'delegated_tool_use_id'],
  job_runs: ['name', 'queue', 'error_code'],
  run_retries: ['error_code'],
};

const FACT_TEXT = ['origin', 'type', 'code', 'file', 'function_name'] as const;
const TOOL_LINKS: ReadonlySet<string> = new Set(['bridge_tool_use_id', 'delegated_tool_use_id']);

const JSON_COLUMNS: ReadonlySet<string> = new Set(['attributes', 'details', 'tags']);

export function createEvidenceMasking() {
  const traces = new Map<string, readonly string[]>();
  return {
    remember(traceId: string | null | undefined, exactSecrets: readonly string[] | undefined): void {
      if (traceId == null || exactSecrets === undefined || exactSecrets.length === 0) return;
      const combined = [...new Set([...(traces.get(traceId) ?? []), ...exactSecrets.filter(Boolean)])];
      // Recent incidents retain their rule for follow-up evidence in this process only.
      traces.delete(traceId);
      traces.set(traceId, combined);
      if (traces.size > TRACE_LIMIT) traces.delete(traces.keys().next().value!);
    },
    any: () => traces.size > 0,
    settings<T extends { secrets: readonly string[] }>(traceId: string | null | undefined, settings: T): T {
      const extra = traceId == null ? undefined : traces.get(traceId);
      return extra === undefined ? settings : { ...settings, secrets: [...settings.secrets, ...extra] };
    },
  };
}

function maskColumn(column: string, input: string, exactSecrets: readonly string[]): string | null {
  const options = { exactSecrets, policy: 'exact-only' as const };
  if (JSON_COLUMNS.has(column)) {
    try {
      // Mask fields before re-encoding so a quote or control character cannot escape the mask.
      return JSON.stringify(redactValue({ value: JSON.parse(input) }, options));
    } catch { /* Some error detail rows hold plain diagnostic text. */ }
  }
  const text = redactSecrets({ input }, options);
  return text !== input && TOOL_LINKS.has(column) ? null : text;
}

async function updateRow(db: SqliteTraceDatabase, table: string, columns: readonly string[], row: SqliteTraceRow,
  secrets: readonly string[],
): Promise<void> {
  const changed: string[] = [];
  const params: SqlValue[] = [];
  for (const column of columns) {
    const value = row[column];
    if (typeof value !== 'string') continue;
    const masked = maskColumn(column, value, secrets);
    if (masked === value) continue;
    changed.push(`${column} = ?`);
    params.push(masked);
  }
  if (changed.length > 0) await db.run({
    sql: `UPDATE ${table} SET ${changed.join(', ')} WHERE rowid = ?`, params: [...params, row.rowid as number | bigint],
  });
}

const asText = (value: unknown): string | null => typeof value === 'string' ? value : null;

function maskedFactGrouping(fact: SqliteTraceRow, error: SqliteTraceRow, secrets: readonly string[]) {
  const masked = (field: typeof FACT_TEXT[number]) => {
    const value = asText(fact[field]);
    return value === null ? null : maskColumn(field, value, secrets);
  };
  const fields = FACT_TEXT.map(masked);
  const [origin, type, code, file, functionName] = fields;
  const operation = asText(error.operation) ?? 'unknown';
  const maskedOperation = maskColumn('operation', operation, secrets) ?? 'unknown';
  if (maskedOperation === operation && FACT_TEXT.every((field, index) => asText(fact[field]) === fields[index])) return undefined;
  const location = file ? [{ file, line: typeof fact.line === 'number' ? fact.line : null, functionName: functionName ?? null }] : [];
  return { origin, ...errorGroup({ type: type ?? null, code: code ?? null, operation: maskedOperation, locations: location }) };
}

/** Error facts have no trace ID. Follow their error ID in each error batch and group by the masked facts. */
async function maskErrorFacts(db: SqliteTraceDatabase, row: SqliteTraceRow, scope: readonly string[], secrets: readonly string[]) {
  const where = `${SAME_TAGS} AND error_id = ?`;
  const key = [...scope, String(row.error_id)];
  const [fact] = await db.query({ sql: `SELECT * FROM error_facts WHERE ${where}`, params: key });
  if (!fact) return;
  const group = maskedFactGrouping(fact, row, secrets);
  if (!group) return;
  await db.run({
    sql: `UPDATE error_facts SET origin = ?, type = ?, code = ?, file = ?, line = ?, function_name = ?,
      group_id = ?, grouped_by = ? WHERE ${where}`,
    params: [group.origin ?? null, group.type, group.code, group.location?.file ?? null, group.location?.line ?? null,
      group.location?.functionName ?? null, group.groupId, group.groupedBy, ...key],
  });
}

async function maskTable(db: SqliteTraceDatabase, table: string, columns: readonly string[],
  { traceId, tags, secrets, facts }: { traceId: string; tags: SqliteTraceTags; secrets: readonly string[]; facts: boolean },
): Promise<void> {
  const owner = scopeValues(tags);
  const scope = [...owner, traceId];
  let cursor: SqlValue = 0;
  while (true) {
    const rows = await db.query({ sql: `SELECT rowid, ${facts ? 'error_id, ' : ''}${columns.join(', ')} FROM ${table}
      WHERE ${SAME_TAGS} AND trace_id = ? AND rowid > ? ORDER BY rowid LIMIT ?`,
      params: [...scope, cursor, BATCH_SIZE] });
    for (const row of rows) {
      if (facts) await maskErrorFacts(db, row, owner, secrets);
      await updateRow(db, table, columns, row, secrets);
    }
    if (rows.length < BATCH_SIZE) return;
    cursor = rows.at(-1)!.rowid as number | bigint;
    await setImmediate();
  }
}

/** Rewrite already committed evidence before the incident itself becomes readable. The rule is held
 * only in memory; the original text and its replacement commit together with the report. */
export async function maskLinkedEvidence(db: SqliteTraceDatabase, traceId: string,
  settings: { tags: SqliteTraceTags; secrets: readonly string[] },
): Promise<void> {
  const factTable = await db.query({ sql: "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'error_facts'" });
  for (const [table, fields] of Object.entries(TEXT_COLUMNS)) {
    const present = await db.query({ sql: `SELECT name FROM pragma_table_info('${table}')` });
    const columns = fields.filter(field => present.some(row => row.name === field));
    if (columns.length > 0) await maskTable(db, table, columns, { traceId, ...settings, facts: table === 'errors' && factTable.length > 0 });
  }
}

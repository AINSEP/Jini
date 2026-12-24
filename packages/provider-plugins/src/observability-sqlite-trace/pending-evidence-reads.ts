import type { SqliteTraceDatabase, SqliteTraceRow } from './contract.js';
import { blankEvidence, FACT_TEXT, TEXT_COLUMNS } from './evidence-masking.js';
import { PENDING_EVIDENCE, pendingTableSql } from './pending-evidence.js';
import type { Query } from './timings.js';

const COLUMNS: Readonly<Record<string, readonly string[]>> = { ...TEXT_COLUMNS, error_facts: [...FACT_TEXT, 'group_id'] };
const tables = Object.keys(COLUMNS).map(table => "'" + table + "'").join(',');
const columnsSql = `SELECT t.name AS evidence_table, c.name AS evidence_column FROM sqlite_master t
  CROSS JOIN pragma_table_info(t.name) c WHERE t.type = 'table' AND t.name IN (${tables})`;
const anyPendingSql = `SELECT 1 FROM main.${PENDING_EVIDENCE} LIMIT 1`;
const quoted = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const sameScope = (left: string, right: string) =>
  `${left}.app = ${right}.app AND ${left}.scenario = ${right}.scenario AND ${left}."commit" = ${right}."commit"`;
const markerLink = (alias: string) => `${sameScope('marker', alias)} AND marker.trace_id = ${alias}.trace_id`;

function isPending(table: string): string {
  if (table === 'error_facts') {
    return `EXISTS (SELECT 1 FROM main.errors owner JOIN main.${PENDING_EVIDENCE} marker ON ${markerLink('owner')}
      WHERE ${sameScope('owner', 'base')} AND owner.error_id = base.error_id)`;
  }
  return `EXISTS (SELECT 1 FROM main.${PENDING_EVIDENCE} marker WHERE ${markerLink('base')})`;
}

function projection(fields: readonly string[], table: string): string[] {
  const text = COLUMNS[table] ?? [];
  const hide = isPending(table);
  return fields.map(field => {
    const col = quoted(field);
    if (!text.includes(field)) return 'base.' + col;
    const blank = field === 'group_id' ? null : blankEvidence(field);
    return `CASE WHEN ${hide} THEN ${blank === null ? 'NULL' : "'" + blank + "'"} ELSE base.${col} END AS ${col}`;
  });
}

/** Shadow the affected tables within the read statement. Other columns remain available for joins
 * and pagination, and even aggregation sees only the masked projection for pending traces. */
function pendingCtes(columns: readonly SqliteTraceRow[], includeRowid: boolean): string {
  const names = new Map<string, string[]>();
  for (const row of columns) {
    const table = String(row.evidence_table);
    const fields = names.get(table) ?? [];
    fields.push(String(row.evidence_column));
    names.set(table, fields);
  }
  return [...names].map(([table, fields]) => {
    const cols = projection(fields, table);
    if (includeRowid) cols.unshift('base.rowid AS rowid');
    return `${quoted(table)} AS NOT MATERIALIZED (SELECT ${cols.join(', ')} FROM main.${quoted(table)} base)`;
  }).join(', ');
}

function applyCtes(sql: string, ctes: string): string {
  if (!ctes) return sql;
  const withClause = /^\s*WITH(?:\s+RECURSIVE)?\b/i.exec(sql)?.[0];
  if (withClause) return `${withClause} ${ctes},${sql.slice(withClause.length)}`;
  if (/^\s*SELECT\b/i.test(sql)) return `WITH ${ctes} ${sql}`;
  return sql;
}

export function protectEvidenceSnapshot(query: Query): Query {
  if (query(pendingTableSql).length === 0 || query(anyPendingSql).length === 0) return query;
  const ctes = pendingCtes(query(columnsSql), true);
  return (sql, params) => query(applyCtes(sql, ctes), params);
}

export async function protectEvidenceReader(db: Pick<SqliteTraceDatabase, 'query'>): Promise<Pick<SqliteTraceDatabase, 'query'>> {
  if ((await db.query({ sql: pendingTableSql })).length === 0) return db;
  const ctes = pendingCtes(await db.query({ sql: columnsSql }), false);
  return { query: request => db.query({ ...request, sql: applyCtes(request.sql, ctes) }) };
}

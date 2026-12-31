import type { SqliteTraceDatabase, SqliteTraceRow } from './contract.js';
import { blankEvidence, FACT_TEXT, TEXT_COLUMNS } from './evidence-masking.js';
import { WITHHELD } from './withheld-schema.js';
import type { Query } from './timings.js';

const COLUMNS: Readonly<Record<string, readonly string[]>> = { ...TEXT_COLUMNS, error_facts: [...FACT_TEXT, 'group_id'] };
const tables = Object.keys(COLUMNS).map(table => "'" + table + "'").join(',');
const columnsSql = `SELECT t.name AS evidence_table, group_concat(c.name) AS evidence_columns FROM sqlite_master t
  CROSS JOIN pragma_table_info(t.name) c WHERE t.type = 'table' AND t.name IN (${tables}) GROUP BY t.name`;
const withheldSchema = `SELECT name, EXISTS (SELECT 1 FROM pragma_table_info('${WITHHELD}') WHERE name = 'pending_rule') AS bounded FROM sqlite_schema WHERE type = 'table' AND name = '${WITHHELD}'`;
const quoted = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const sameScope = (left: string, right: string) =>
  `${left}.app = ${right}.app AND ${left}.scenario = ${right}.scenario AND ${left}."commit" = ${right}."commit"`;
const markerLink = (alias: string) => `${sameScope('marker', alias)} AND marker.trace_id = ${alias}.trace_id`;

function isWithheld(table: string, bounded: boolean): string {
  const row = table === 'error_facts' ? 'owner' : 'base';
  const cutoff = table === 'error_facts' ? 'errors' : table;
  const range = bounded ? ` AND (marker.pending_rule IS NULL OR ${row}.rowid <= marker.through_${cutoff})` : '';
  if (table === 'error_facts') {
    return `EXISTS (SELECT 1 FROM main.errors owner JOIN main.${WITHHELD} marker ON ${markerLink('owner')}
      WHERE ${sameScope('owner', 'base')} AND owner.error_id = base.error_id AND marker.owner_token IS NULL${range})`;
  }
  return `EXISTS (SELECT 1 FROM main.${WITHHELD} marker WHERE ${markerLink('base')} AND marker.owner_token IS NULL${range})`;
}

function projection(fields: readonly string[], table: string, bounded: boolean): string[] {
  const text = COLUMNS[table] ?? [];
  const hide = isWithheld(table, bounded);
  return fields.map(field => {
    const col = quoted(field);
    if (!text.includes(field)) return 'base.' + col;
    const blank = field === 'group_id' ? null : blankEvidence(field);
    return `CASE WHEN ${hide} THEN ${blank === null ? 'NULL' : "'" + blank + "'"} ELSE base.${col} END AS ${col}`;
  });
}

/** Shadow the affected tables within the read statement. Other columns remain available for joins
 * and pagination, and even aggregation sees only the masked projection for pending traces. */
function withheldCtes(columns: readonly SqliteTraceRow[], includeRowid: boolean, bounded: boolean): string {
  return columns.map(row => {
    const table = String(row.evidence_table);
    const fields = String(row.evidence_columns).split(',');
    const cols = projection(fields, table, bounded);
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
  const [schema] = query(withheldSchema);
  if (!schema) return query;
  if (query(`SELECT 1 FROM main.${WITHHELD} WHERE owner_token IS NULL LIMIT 1`).length === 0) return query;
  const ctes = withheldCtes(query(columnsSql), true, Boolean(schema.bounded));
  return (sql, params) => query(applyCtes(sql, ctes), params);
}

export async function protectEvidenceReader(db: Pick<SqliteTraceDatabase, 'query'>): Promise<Pick<SqliteTraceDatabase, 'query'>> {
  // A file that no current writer has opened has withheld nothing.
  const [schema] = await db.query({ sql: withheldSchema });
  if (!schema) return db;
  const ctes = withheldCtes(await db.query({ sql: columnsSql }), false, Boolean(schema.bounded));
  return { query: async request => db.query({ ...request, sql: applyCtes(request.sql, ctes) }) };
}

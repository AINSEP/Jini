import type { SqliteTraceDatabase, SqliteTraceRow } from './contract.js';
import { blankEvidence, FACT_TEXT, TEXT_COLUMNS } from './evidence-masking.js';
import { LEGACY_WITHHELD, WITHHELD } from './withheld-schema.js';
import type { Query } from './timings.js';

const COLUMNS: Readonly<Record<string, readonly string[]>> = { ...TEXT_COLUMNS, error_facts: [...FACT_TEXT, 'group_id'] };
const tables = Object.keys(COLUMNS).map(table => "'" + table + "'").join(',');
const columnsSql = `SELECT t.name AS evidence_table, group_concat(c.name) AS evidence_columns FROM sqlite_master t
  CROSS JOIN pragma_table_info(t.name) c WHERE t.type = 'table' AND t.name IN (${tables}) GROUP BY t.name`;
const withheldSchema = `SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('${WITHHELD}', '${LEGACY_WITHHELD}')`;
const quoted = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const sameScope = (left: string, right: string) =>
  `${left}.app = ${right}.app AND ${left}.scenario = ${right}.scenario AND ${left}."commit" = ${right}."commit"`;
const markerLink = (alias: string) => `${sameScope('marker', alias)} AND marker.trace_id = ${alias}.trace_id`;

function isWithheld(table: string, ledger: string): string {
  const condition = ledger === WITHHELD ? ' AND marker.owner_token IS NULL' : '';
  if (table === 'error_facts') {
    return `EXISTS (SELECT 1 FROM main.errors owner JOIN main.${ledger} marker ON ${markerLink('owner')}
      WHERE ${sameScope('owner', 'base')} AND owner.error_id = base.error_id${condition})`;
  }
  return `EXISTS (SELECT 1 FROM main.${ledger} marker WHERE ${markerLink('base')}${condition})`;
}

function projection(fields: readonly string[], table: string, ledger: string): string[] {
  const text = COLUMNS[table] ?? [];
  const hide = isWithheld(table, ledger);
  return fields.map(field => {
    const col = quoted(field);
    if (!text.includes(field)) return 'base.' + col;
    const blank = field === 'group_id' ? null : blankEvidence(field);
    return `CASE WHEN ${hide} THEN ${blank === null ? 'NULL' : "'" + blank + "'"} ELSE base.${col} END AS ${col}`;
  });
}

/** Shadow the affected tables within the read statement. Other columns remain available for joins
 * and pagination, and even aggregation sees only the masked projection for pending traces. */
function withheldCtes(columns: readonly SqliteTraceRow[], includeRowid: boolean, ledger: string): string {
  return columns.map(row => {
    const table = String(row.evidence_table);
    const fields = String(row.evidence_columns).split(',');
    const cols = projection(fields, table, ledger);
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

function ledgerOf(rows: readonly SqliteTraceRow[]): string | undefined {
  return rows.some(row => row.name === WITHHELD) ? WITHHELD : rows[0]?.name as string | undefined;
}

export function protectEvidenceSnapshot(query: Query): Query {
  const ledger = ledgerOf(query(withheldSchema));
  if (ledger === undefined || query(`SELECT 1 FROM main.${ledger} ${ledger === WITHHELD ? 'WHERE owner_token IS NULL' : ''} LIMIT 1`).length === 0) return query;
  const ctes = withheldCtes(query(columnsSql), true, ledger);
  return (sql, params) => query(applyCtes(sql, ctes), params);
}

function legacyRead(sql: string): string {
  if (!/^\s*(?:WITH|SELECT)\b/i.test(sql)) return sql;
  // A query-only port cannot hold a read snapshot across calls. If migration has installed the
  // ledger since discovery, fail closed in the same statement that reads the legacy evidence.
  return `SELECT * FROM (${sql}) WHERE NOT EXISTS (SELECT 1 FROM sqlite_schema WHERE name = '${WITHHELD}')`;
}

export async function protectEvidenceReader(db: Pick<SqliteTraceDatabase, 'query'>): Promise<Pick<SqliteTraceDatabase, 'query'>> {
  const ledger = ledgerOf(await db.query({ sql: withheldSchema }));
  const ctes = ledger === undefined ? '' : withheldCtes(await db.query({ sql: columnsSql }), false, ledger);
  return { query: async request => {
    const sql = applyCtes(request.sql, ctes);
    return db.query({ ...request, sql: ledger === WITHHELD ? sql : legacyRead(sql) });
  } };
}

import type { SqliteTraceDatabase, SqliteTraceRow, SqliteTraceTags, SqlValue } from './contract.js';
import { FACT_TEXT, TEXT_COLUMNS, maskFact, maskFields, maskJson, type EvidenceRule } from './evidence-masking.js';
import { SAME_TAGS, scopeValues } from './scope.js';
import { tableNames } from './signal-tables.js';

import { extraTraceTables } from './trace-table-catalog.js';

const ROW_LIMIT = 256;
const TEXT_LIMIT = 1024 * 1024;

interface EvidenceBudget { rows: number; bytes: number }

export function evidenceBudget(): EvidenceBudget {
  return { rows: ROW_LIMIT, bytes: TEXT_LIMIT };
}
const marks = (rows: readonly unknown[]) => rows.map(() => '?').join(', ');
const bytesOf = (alias: string, columns: readonly string[], octets: boolean) =>
  columns.map(name => {
    const column = `${alias}."${name}"`;
    const length = octets ? `octet_length(${column})` : `length(CAST(${column} AS BLOB))`;
    return `coalesce(${length}, 0)`;
  }).join(' + ');

export const LINKED_TABLES = [...Object.keys(TEXT_COLUMNS), 'resource_samples', 'run_timings'];

/** No index name is part of a data query. A missing lookup must never trigger an unbounded scan. */
export async function hasTraceLookup(db: SqliteTraceDatabase, table: string): Promise<boolean> {
  const rows = await db.query({
    sql: `SELECT 1 FROM pragma_index_list(?) found
      WHERE found.partial = 0 AND (SELECT group_concat(name, ',') FROM pragma_index_info(found.name))
        = 'app,scenario,commit,trace_id' LIMIT 1`,
    params: [table],
  });
  return rows.length !== 0;
}

const factsJoin = `LEFT JOIN error_facts fact ON fact.app = evidence.app AND fact.scenario = evidence.scenario
  AND fact."commit" = evidence."commit" AND fact.error_id = evidence.error_id`;

interface Scope { readonly tags: SqliteTraceTags; readonly traceId: string }
interface Shape { readonly withFacts: boolean; readonly octets: boolean }
interface EvidenceTable {
  readonly table: string;
  readonly fields: readonly string[];
  readonly json?: ReadonlySet<string>;
}

interface Window extends EvidenceTable { readonly ids: readonly SqlValue[] }

export async function evidenceTables(db: SqliteTraceDatabase, present: ReadonlySet<string>): Promise<EvidenceTable[]> {
  // Built-in positions are durable in withheld_traces. Append new positions without renumbering them.
  const builtIn = Object.entries(TEXT_COLUMNS).map(([table, fields]) => ({ table, fields }));
  const extra = (await extraTraceTables(db, present)).map(({ table, text }) => ({
    table, fields: Object.keys(text), json: new Set(Object.keys(text).filter(field => text[field] === 'json')),
  }));
  return [...builtIn, ...extra.filter(entry => entry.fields.length > 0)];
}

async function measureWindow(db: SqliteTraceDatabase, scope: Scope, { table, fields }: EvidenceTable, limit: number, { withFacts, octets }: Shape) {
  const factsSize = withFacts ? ` + ${bytesOf('fact', FACT_TEXT, octets)}` : '';
  const factsCount = withFacts ? ' + (fact.rowid IS NOT NULL)' : '';
  return db.query({
    sql: `SELECT evidence.rowid AS id, ${bytesOf('evidence', fields, octets)}${factsSize} AS bytes,
      1${factsCount} AS records FROM ${table} evidence ${withFacts ? factsJoin : ''}
      WHERE evidence.app = ? AND evidence.scenario = ? AND evidence."commit" = ? AND evidence.trace_id = ?
      LIMIT ?`,
    params: [...scopeValues(scope.tags), scope.traceId, limit],
  });
}

function exhausted(budget: EvidenceBudget): boolean {
  return budget.rows < 0 || budget.bytes < 0;
}

async function planRewrite(db: SqliteTraceDatabase, scope: Scope, budget: EvidenceBudget): Promise<Window[] | undefined> {
  if (exhausted(budget)) return undefined;
  const plan: Window[] = [];
  const present = await tableNames(db);
  // Modern SQLite reads this length from the record header without loading the text.
  const octets = (await db.query({ sql: "SELECT 1 FROM pragma_function_list WHERE name = 'octet_length'" })).length > 0;
  const linked = (await evidenceTables(db, present)).filter(({ table }) => present.has(table));
  for (const entry of linked) {
    if (!await hasTraceLookup(db, entry.table)) {
      budget.rows = -1;
      return undefined;
    }
    const rows = await measureWindow(db, scope, entry, budget.rows + 1, { octets, withFacts: entry.table === 'errors' && present.has('error_facts') });
    budget.rows -= rows.reduce((size, row) => size + Number(row.records), 0);
    budget.bytes -= rows.reduce((size, row) => size + Number(row.bytes), 0);
    if (exhausted(budget)) return undefined;
    if (rows.length) plan.push({ ...entry, ids: rows.map(row => row.id as SqlValue) });
  }
  return plan;
}

async function rewriteRow(db: SqliteTraceDatabase, table: string, id: SqlValue,
  values: Readonly<Record<string, SqlValue>>,
): Promise<void> {
  const fields = Object.entries(values);
  if (fields.length === 0) return;
  await db.run({
    sql: `UPDATE ${table} SET ${fields.map(([field]) => '"' + field + '" = ?').join(', ')} WHERE rowid = ?`,
    params: [...fields.map(([, value]) => value), id],
  });
}

export async function rewriteError(db: SqliteTraceDatabase, row: SqliteTraceRow, rule: Exclude<EvidenceRule, undefined>) {
  const [fact] = (await tableNames(db)).has('error_facts') ? await db.query({
    sql: `SELECT rowid, ${FACT_TEXT.join(', ')}, line FROM error_facts WHERE ${SAME_TAGS} AND error_id = ?`,
    params: [String(row.app), String(row.scenario), String(row.commit), String(row.error_id)],
  }) : [];
  const operation = String(row.operation);
  if (fact) await rewriteRow(db, 'error_facts', fact.rowid as SqlValue, maskFact(fact, operation, rule));
  await rewriteRow(db, 'errors', row.rowid as SqlValue, {
    ...(operation === 'run.failure' && { run_failure: 1 }),
    ...Object.fromEntries(maskFields(row, TEXT_COLUMNS.errors!, rule)),
  });
}

export async function rewriteSpan(db: SqliteTraceDatabase, prior: SqliteTraceRow, rule: Exclude<EvidenceRule, undefined>) {
  const id = prior.rowid as SqlValue;
  const [row] = await db.query({ sql: `SELECT ${TEXT_COLUMNS.spans!.join(', ')} FROM spans WHERE rowid = ?`, params: [id] });
  if (row) await rewriteRow(db, 'spans', id, Object.fromEntries(maskFields(row, TEXT_COLUMNS.spans!, rule)));
}

function rewriteFields(row: SqliteTraceRow, { fields, json }: EvidenceTable, secrets: readonly string[]) {
  const plain = fields.filter(field => !json?.has(field));
  const structured = [...(json ?? [])].flatMap(field => {
    const value = row[field];
    // Work on parsed values so JSON quoting cannot hide a secret or corrupt the stored shape.
    if (typeof value !== 'string') return [];
    const masked = maskJson(value, secrets);
    return masked === value ? [] : [[field, masked] as const];
  });
  return Object.fromEntries([...maskFields(row, plain, secrets), ...structured]);
}

async function rewriteWindow(db: SqliteTraceDatabase, window: Window, secrets: readonly string[]) {
  const { table, ids, fields } = window;
  const keys = table === 'errors' ? 'app, scenario, "commit", error_id, ' : '';
  const rows = await db.query({
    sql: `SELECT rowid AS rowid, ${keys}${fields.map(field => '"' + field + '"').join(', ')} FROM ${table} WHERE rowid IN (${marks(ids)})`,
    params: ids,
  });
  for (const row of rows) {
    if (table === 'errors') await rewriteError(db, row, secrets);
    else await rewriteRow(db, table, row.rowid as SqlValue, rewriteFields(row, window, secrets));
  }
}

/** Measure before loading any text. If the whole trace cannot fit, leave its evidence for maintenance. */
export async function maskStoredTrace(db: SqliteTraceDatabase, tags: SqliteTraceTags, traceId: string, secrets: readonly string[], budget: EvidenceBudget) {
  const plan = await planRewrite(db, { tags, traceId }, budget);
  if (plan === undefined) return false;
  for (const window of plan) await rewriteWindow(db, window, secrets);
  return true;
}

/** Build this check while holding the deletion lock. A second writer can create a signal table lazily. */
export async function noLinkedRows(db: SqliteTraceDatabase, alias: string): Promise<string> {
  const tables = await tableNames(db);
  const extra = await extraTraceTables(db, tables);
  return [...LINKED_TABLES, ...extra.map(entry => entry.table)].filter(table => tables.has(table)).map(table => `NOT EXISTS (SELECT 1 FROM ${table} kept
    WHERE kept.app = ${alias}.app AND kept.scenario = ${alias}.scenario AND kept."commit" = ${alias}."commit"
    AND kept.trace_id = ${alias}.trace_id)`).join(' AND ');
}

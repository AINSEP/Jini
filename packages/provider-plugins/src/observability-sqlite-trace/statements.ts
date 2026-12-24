import type { SqlValue } from './contract.js';

export interface Statement {
  readonly sql: string;
  readonly params: readonly SqlValue[];
  /** Which bound parameters carry row fields, followed by any predicates' parameters. */
  readonly bound?: { table: string; columns: readonly string[]; operation?: string };
}

const TAG_COLUMNS = ['app', 'scenario', 'commit'] as const;
export const RUN_KEY = [...TAG_COLUMNS, 'trace_id'] as const;
export const TURN_KEY = [...RUN_KEY, 'turn_id'] as const;
export const TOOL_KEY = [...RUN_KEY, 'tool_call_id'] as const;
export const SPAN_KEY = [...TAG_COLUMNS, 'span_id'] as const;
export const ERROR_KEY = [...TAG_COLUMNS, 'error_id'] as const;

/** Quotes one identifier this module itself chose; values never take this path. */
function quote({ name }: { name: string }): string {
  return `"${name.replaceAll('"', '""')}"`;
}

export interface ExistingRow { readonly table: string; readonly where: Readonly<Record<string, SqlValue>> }

function rowSource({ values, unless }: { values: string; unless: ExistingRow | undefined }): Statement {
  if (unless === undefined) return { sql: `VALUES (${values})`, params: [] };
  const conditions = Object.entries(unless.where);
  return {
    sql: `SELECT ${values} WHERE NOT EXISTS (SELECT 1 FROM ${quote({ name: unless.table })} WHERE `
      + `${conditions.map(([column]) => `${quote({ name: column })} = ?`).join(' AND ')})`,
    params: conditions.map(([, value]) => value),
  };
}

/** One row as an upsert; `undefined` fields are absent, never written as NULL. `assign` gives a column
 * updated on conflict its own SQL expression instead of the incoming value. `unless` writes nothing
 * while that table has a row with those values. */
export function upsert<Row extends Readonly<Record<string, unknown>>>({ table, conflictOn, row, updateWhere, assign = {}, unless }: { table: string; conflictOn: readonly string[]; row: Row; updateWhere?: string; assign?: Readonly<Record<string, string>>; unless?: ExistingRow | undefined }): Statement {
  const columns = Object.keys(row).filter(column => row[column] !== undefined);
  const updates = columns.filter(column => !conflictOn.includes(column));
  const names = columns.map(column => quote({ name: column })).join(', ');
  // An expression index (resource_samples) needs SQLite's targetless ON CONFLICT.
  const conflict = conflictOn.length ? ' (' + conflictOn.map(column => quote({ name: column })).join(', ') + ')' : '';
  const assignment = updates.map(column => `${quote({ name: column })} = ${assign[column] ?? `excluded.${quote({ name: column })}`}`).join(', ');
  const condition = updateWhere === undefined ? '' : ' WHERE ' + updateWhere;
  const source = rowSource({ values: columns.map(() => '?').join(', '), unless });
  return {
    sql: `INSERT INTO ${quote({ name: table })} (${names}) ${source.sql}`
      + (updates.length === 0 ? ' ON CONFLICT DO NOTHING' : ` ON CONFLICT${conflict} DO UPDATE SET ${assignment}${condition}`),
    params: [...columns.map(column => row[column] as SqlValue), ...source.params],
    bound: { table, columns },
  };
}

/** One terminal write to an already-inserted span; unknown ids are a no-op. */
export function update<Row extends Readonly<Record<string, unknown>>>({ table, row, where }: { table: string; row: Row; where: Readonly<Record<string, SqlValue>> }): Statement {
  const assignments = Object.entries(row).filter((entry): entry is [string, SqlValue] => entry[1] !== undefined);
  const conditions = Object.entries(where);
  return {
    sql: `UPDATE ${quote({ name: table })} SET ${assignments.map(([column]) => `${quote({ name: column })} = ?`).join(', ')}`
      + ` WHERE ${conditions.map(([column]) => `${quote({ name: column })} = ?`).join(' AND ')}`,
    params: [...assignments.map(([, value]) => value), ...conditions.map(([, value]) => value)],
    bound: { table, columns: assignments.map(([name]) => name) },
  };
}

export function remove({ table, where }: ExistingRow): Statement {
  const conditions = Object.entries(where);
  return {
    sql: `DELETE FROM ${quote({ name: table })} WHERE ${conditions.map(([column]) => `${quote({ name: column })} = ?`).join(' AND ')}`,
    params: conditions.map(([, value]) => value),
  };
}

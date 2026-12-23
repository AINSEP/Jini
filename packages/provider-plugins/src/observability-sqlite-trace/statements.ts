import type { SqlValue } from './contract.js';

export interface Statement { readonly sql: string; readonly params: readonly SqlValue[] }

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

/** One row as an upsert; `undefined` fields are absent, never written as NULL. `assign` gives a column
 * updated on conflict its own SQL expression instead of the incoming value. */
export function upsert<Row extends Readonly<Record<string, unknown>>>({ table, conflictOn, row, updateWhere, assign = {} }: { table: string; conflictOn: readonly string[]; row: Row; updateWhere?: string; assign?: Readonly<Record<string, string>> }): Statement {
  const columns = Object.keys(row).filter(column => row[column] !== undefined);
  const updates = columns.filter(column => !conflictOn.includes(column));
  const names = columns.map(column => quote({ name: column })).join(', ');
  // An expression index (resource_samples) needs SQLite's targetless ON CONFLICT.
  const conflict = conflictOn.length ? ' (' + conflictOn.map(column => quote({ name: column })).join(', ') + ')' : '';
  const assignment = updates.map(column => `${quote({ name: column })} = ${assign[column] ?? `excluded.${quote({ name: column })}`}`).join(', ');
  const condition = updateWhere === undefined ? '' : ' WHERE ' + updateWhere;
  return {
    sql: `INSERT INTO ${quote({ name: table })} (${names}) VALUES (${columns.map(() => '?').join(', ')})`
      + (updates.length === 0 ? ' ON CONFLICT DO NOTHING' : ` ON CONFLICT${conflict} DO UPDATE SET ${assignment}${condition}`),
    params: columns.map(column => row[column] as SqlValue),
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
  };
}

import { redactSecrets, redactValue } from '@jini-ai/core/redaction';
import type { SqliteTraceRow } from './contract.js';
import { errorGroup } from './error-group.js';
import type { Statement } from './statements.js';

// Descriptive evidence that is linked to a trace. Run timings and resource samples add measurements
// and join IDs only. Launches, counters, freezes, runaway warnings, startup steps, page
// paints and process samples lack a trace link. Fixed state labels and the protected join keys
// remain usable.
export const TEXT_COLUMNS: Readonly<Record<string, readonly string[]>> = {
  spans: ['kind', 'name', 'outcome', 'attributes', 'error_type', 'error_message', 'test_run_name'],
  errors: ['operation', 'label', 'level', 'code', 'message', 'stack', 'details', 'attributes', 'diagnostic_message'],
  runs: ['agent_id', 'provider', 'model', 'input_text', 'error_message', 'diagnostic_message', 'error_code', 'tags'],
  turns: ['model', 'input_text', 'output_text', 'reasoning_text', 'error_message', 'diagnostic_message', 'error_code', 'stop_reason', 'cost_source'],
  tool_calls: ['name', 'input_text', 'output_text', 'diagnostic_message', 'error_class', 'failure_stage', 'bridge_tool_use_id', 'delegated_tool_use_id', 'child_threads_json'],
  job_runs: ['name', 'queue', 'error_code'],
  run_retries: ['error_code'],
  crashes: ['role', 'app_version', 'reason', 'last_operation', 'error_type', 'error_code', 'locations'],
};

export const FACT_TEXT = ['origin', 'type', 'code', 'file', 'function_name'] as const;
const TOOL_LINKS: ReadonlySet<string> = new Set(['bridge_tool_use_id', 'delegated_tool_use_id', 'child_threads_json']);

const JSON_COLUMNS: ReadonlySet<string> = new Set(['attributes', 'details', 'tags', 'locations']);

/** Undefined allows normal capture. Null withholds text without knowing the original secrets. */
export type EvidenceRule = readonly string[] | null | undefined;

export function blankEvidence(column: string): string | null {
  if (column === 'tags' || column === 'locations') return '[]';
  if (column === 'attributes') return '{}';
  if (TOOL_LINKS.has(column) || column === 'test_run_name' || column === 'latest_id') return null;
  return '';
}

export function maskJson(input: string, secrets: readonly string[]): string {
  try {
    // Mask fields before re-encoding so a quote or control character cannot escape the mask.
    return JSON.stringify(redactValue({ value: JSON.parse(input) }, { exactSecrets: secrets, policy: 'exact-only' }));
  } catch { /* Some error detail rows hold plain diagnostic text. */ }
  return redactSecrets({ input }, { exactSecrets: secrets, policy: 'exact-only' });
}

export function maskColumn(column: string, input: string, rule: Exclude<EvidenceRule, undefined>): string | null {
  if (rule === null) return blankEvidence(column);
  if (JSON_COLUMNS.has(column)) return maskJson(input, rule);
  const text = redactSecrets({ input }, { exactSecrets: rule, policy: 'exact-only' });
  return text !== input && TOOL_LINKS.has(column) ? null : text;
}

export function maskFields(row: SqliteTraceRow, columns: readonly string[], rule: Exclude<EvidenceRule, undefined>) {
  return columns.flatMap(column => {
    const value = row[column];
    if (typeof value !== 'string') return [];
    const masked = maskColumn(column, value, rule);
    return masked === value ? [] : [[column, masked] as const];
  });
}

const asText = (value: unknown): string | null => typeof value === 'string' ? value : null;

/** Regroup using exactly the masked facts and operation, including when a write supplies new facts. */
export function maskFact(fact: SqliteTraceRow, operation: string, rule: Exclude<EvidenceRule, undefined>) {
  const changed = maskFields(fact, FACT_TEXT, rule);
  const maskedOperation = maskColumn('operation', operation, rule) ?? '';
  if (changed.length === 0 && maskedOperation === operation && rule !== null) return {};
  const row = { ...fact, ...Object.fromEntries(changed) };
  const file = asText(row.file);
  const line = typeof row.line === 'number' ? row.line : null;
  const location = file ? [{ file, line, functionName: asText(row.function_name) }] : [];
  const group = errorGroup({ type: asText(row.type), code: asText(row.code), operation: maskedOperation, locations: location });
  return { ...Object.fromEntries(changed), line: group.location?.line ?? null,
    group_id: group.groupId, grouped_by: group.groupedBy };
}

export function maskStatement(statement: Statement, rule: EvidenceRule): Statement {
  const { bound } = statement;
  if (bound === undefined || rule === undefined) return statement;
  const columns = TEXT_COLUMNS[bound.table];
  if (columns === undefined && bound.operation === undefined) return statement;
  const original = Object.fromEntries(bound.columns.map((column, index) => [column, statement.params[index]]));
  const changed: Readonly<Record<string, unknown>> = bound.operation === undefined
    ? Object.fromEntries(maskFields(original, columns ?? [], rule)) : maskFact(original, bound.operation, rule);
  return { ...statement, params: statement.params.map((value, index) => {
    const column = bound.columns[index];
    return column !== undefined && Object.hasOwn(changed, column) ? changed[column] as typeof value : value;
  }) };
}

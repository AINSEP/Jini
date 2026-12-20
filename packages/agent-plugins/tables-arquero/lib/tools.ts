import { Validator, type Schema } from '@cfworker/json-schema';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { aggregateStep } from '../../spreadsheets/lib/aggregate.js';
import { deriveStep } from '../../spreadsheets/lib/derive.js';
import { filterStep } from '../../spreadsheets/lib/filter.js';
import type { Frame } from '../../spreadsheets/lib/frame.js';
import { fail, type Cell } from '../../spreadsheets/lib/types.js';
import { loadCsv, loadInline, type Source } from './input.js';
import type { Limits } from './limits.js';

const name = { type: 'string', minLength: 1, maxLength: 256 };
const cell = { type: ['number', 'string', 'null'] };

function list(items: object, maxItems: number) {
  return { type: 'array', items, maxItems, minItems: 1 };
}

function object(properties: Record<string, object>, required: string[]) {
  return { type: 'object' as const, properties, required, additionalProperties: false };
}

const sources = {
  jiniAttachmentId: { type: 'string', pattern: '^attachment:.+', maxLength: 256, description: 'Opaque ID of a chat attachment granted to this run.' },
  delimiter: { enum: [',', ';', '\t', '|'], description: 'CSV delimiter override. Omit to detect it.' },
  table: object({
    columns: list(name, 128),
    rows: { type: 'array', items: list(cell, 128), maxItems: 50_000 },
  }, ['columns', 'rows']),
};
const sourceExample = { jiniAttachmentId: 'attachment:example' };
const column = { column: name };
const definitions = [
  {
    name: 'table_parse_csv', title: 'Parse a CSV attachment', summary: 'Parse a delimited chat attachment into table columns and rows.',
    use: 'You want to read an attached CSV, TSV, semicolon-delimited or pipe-delimited table.',
    near: 'You only need column statistics. Use table_describe.',
    args: 'Pass jiniAttachmentId. Omit delimiter to detect comma, semicolon, tab or pipe.',
    returns: 'Ordered columns, a row preview, total row count, and whether the preview is truncated.',
    keywords: ['csv', 'tsv', 'semicolon', 'tab', 'pipe', 'delimiter', 'parse', 'upload', 'attachment'],
    queries: ['analyze my csv', 'open the TSV I attached', 'parse this semicolon file'],
    options: {}, required: ['jiniAttachmentId'], example: sourceExample,
  },
  {
    name: 'table_describe', title: 'Describe a table', summary: 'Summarize column types, counts, nulls and basic numeric statistics.',
    use: 'You need exact column names, missing-value counts or a quick numeric profile.',
    near: 'You need grouped totals. Use table_aggregate.',
    args: 'Pass jiniAttachmentId or an inline table with columns and rows.',
    returns: 'Row count and column profiles with type, present and null counts, minimum, maximum and mean for numeric columns.',
    keywords: ['csv', 'table', 'spreadsheet', 'columns', 'types', 'nulls', 'statistics', 'profile', 'summary'],
    queries: ['summarize spreadsheet', 'analyze my csv', 'how many cells are missing'],
    options: {}, required: [], example: sourceExample,
  },
  {
    name: 'table_aggregate', title: 'Group and aggregate a table', summary: 'Group rows by column values and calculate measures for each group.',
    use: 'You need totals by category, a group by month, or grouped values to show in a pivot.',
    near: 'You need individual matching rows. Use table_filter.',
    args: 'Pass a source, optional by columns, and measures {name, op, column}. Count needs no column.',
    returns: 'Group key columns and measures in a bounded row preview, with total groups and a truncation flag.',
    keywords: ['group by', 'aggregate', 'pivot', 'rollup', 'sum', 'mean', 'median', 'distinct', 'count'],
    queries: ['group by region and total revenue', 'pivot by region and month', 'conversion rate by month'],
    options: {
      by: { ...list(name, 6), minItems: 0, uniqueItems: true },
      measures: list(object({ name, op: { enum: ['count', 'sum', 'mean', 'median', 'min', 'max', 'distinct'] }, ...column }, ['name', 'op']), 20),
    },
    required: ['measures'], example: { ...sourceExample, by: ['Region'], measures: [{ name: 'Total', op: 'sum', column: 'Sales' }] },
  },
  {
    name: 'table_derive', title: 'Derive table columns', summary: 'Compute table columns with structured arithmetic or calendar buckets.',
    use: 'You need a rate, a calculated value, or a month or week bucket.',
    near: 'You need grouped reductions across rows. Use table_aggregate.',
    args: 'Pass a source and derivations. Use {name, expr} with {col}, {num}, or {op, args}, or {name, fn, column} for a date bucket.',
    returns: 'Ordered columns and a bounded preview of calculated rows.',
    keywords: ['derive', 'calculate', 'expression', 'formula', 'arithmetic', 'percentage', 'conversion rate', 'month', 'date bucket'],
    queries: ['calculate conversion rate by month', 'derive a percentage from two columns', 'bucket dates by month'],
    options: {
      derivations: list({ oneOf: [
        object({ name, expr: { type: 'object', minProperties: 1, maxProperties: 2 } }, ['name', 'expr']),
        object({ name, fn: { enum: ['year', 'month', 'day', 'week_start'] }, ...column }, ['name', 'fn', 'column']),
      ] }, 20),
    },
    required: ['derivations'], example: { ...sourceExample, derivations: [{ name: 'Month', fn: 'month', column: 'Date' }] },
  },
  {
    name: 'table_filter', title: 'Filter table rows', summary: 'Keep rows that match all supplied column predicates.',
    use: 'You need records in a range, matching text, or missing values.',
    near: 'You need counts or totals by group. Use table_aggregate.',
    args: 'Pass a source and conditions {column, op, value}. Use isnull or notnull for null tests and a list for in or notin.',
    returns: 'Ordered columns and a bounded preview with total matching rows and a truncation flag.',
    keywords: ['filter', 'select', 'where', 'match', 'predicate', 'contains', 'range', 'null', 'membership'],
    queries: ['show rows where sales exceed 100', 'exclude empty categories', 'filter my csv by region'],
    options: {
      conditions: list(object({
        ...column, op: { enum: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'notin', 'contains', 'isnull', 'notnull'] },
        value: { anyOf: [cell, list(cell, 200)] },
      }, ['column', 'op']), 20),
    },
    required: ['conditions'], example: { ...sourceExample, conditions: [{ column: 'Sales', op: 'gt', value: 100 }] },
  },
] satisfies Definition[];

interface Definition {
  name: string;
  title: string;
  summary: string;
  use: string;
  near: string;
  args: string;
  returns: string;
  keywords: string[];
  queries: string[];
  options: Record<string, object>;
  required: string[];
  example: object;
}

function tool(definition: Definition): Tool {
  const { name, title, summary, use, near, args, returns, keywords, queries, options, required, example } = definition;
  const { table, ...attachment } = sources;
  const attachmentOnly = name === 'table_parse_csv';
  return {
    name, title,
    description: [summary, 'Use when: ' + use, "Don't use when: " + near, 'Arguments: ' + args,
      'Returns: ' + returns, 'Side effects: Reads the selected input for this call.',
      'Fails when: The source is unavailable, malformed, or too large, or a column or operation is invalid.'].join('\n'),
    inputSchema: { ...object({ ...(attachmentOnly ? attachment : sources), ...options }, required), examples: [example],
      // Exactly one input source is allowed. The delimiter belongs only to the attachment variant.
      ...(attachmentOnly ? {} : { oneOf: [{ required: ['jiniAttachmentId'] }, { required: ['table'], not: { required: ['delimiter'] } }] }) },
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
    _meta: { 'jini.ai/search': { summary, keywords, queries } },
  };
}

export const tools = definitions.map(tool);
const validators = new Map(tools.map(item => [item.name, new Validator(item.inputSchema as Schema)]));

function numericStats(cells: number[]) {
  if (cells.length === 0) return {};
  let min = Infinity;
  let max = -Infinity;
  let mean = 0;
  for (const value of cells) {
    min = Math.min(min, value);
    max = Math.max(max, value);
    // Scale terms before summation so an intermediate sum of large finite cells cannot overflow.
    mean += value / cells.length;
  }
  return { min, max, mean: Number.isFinite(mean) ? mean : null };
}

function describe(frame: Frame) {
  const columns = frame.columns.map(({ id, name, type }) => {
    const present = frame.data[id]!.filter(value => value !== null);
    return { name, type, count: present.length, nullCount: frame.rowCount - present.length,
      ...numericStats(present.filter(value => typeof value === 'number')) };
  });
  return { rowCount: frame.rowCount, columns };
}

function preview(frame: Frame, limits: Limits) {
  const columns = frame.columns.map(column => column.name);
  const rows: Cell[][] = [];
  let bytes = Buffer.byteLength(JSON.stringify({ columns, rows, rowCount: frame.rowCount, truncated: false }));
  for (let index = 0; index < Math.min(frame.rowCount, limits.outputRows); index++) {
    const row = frame.columns.map(({ id }) => frame.data[id]![index] ?? null);
    const json = JSON.stringify(row);
    bytes += Buffer.byteLength(json) + 1;
    // Stop before a wide result can overwhelm the tool response even within its row budget.
    if (bytes > limits.maxOutputBytes) break;
    rows.push(row);
  }
  return { columns, rows, rowCount: frame.rowCount, truncated: rows.length < frame.rowCount };
}

interface Input extends Source {
  by?: string[];
  measures?: unknown;
  derivations?: unknown;
  conditions?: unknown;
}

function transform(name: string, frame: Frame, input: Input) {
  switch (name) {
    case 'table_aggregate': return aggregateStep({ frame, spec: input });
    case 'table_derive': return deriveStep({ frame, items: input.derivations });
    case 'table_filter': return filterStep({ frame, conditions: input.conditions });
    default: return { ok: true as const, value: frame };
  }
}

export async function invoke(name: string, args: unknown, metadata: unknown, limits: Limits) {
  const validator = validators.get(name);
  if (!validator) return fail({ code: 'unknown_tool', message: 'Choose one of the listed table tools.' });
  // Keep validation and transformation work bounded even for large inline tool arguments.
  if (Buffer.byteLength(JSON.stringify(args)) > limits.maxBytes) {
    return fail({ code: 'too_large', message: `Table arguments exceed ${limits.maxBytes} bytes.` });
  }
  // MCP clients may skip input validation. Validate before inspecting data or running a verb.
  if (!validator.validate(args).valid) {
    return fail({ code: 'bad_input', message: 'Provide one table source and arguments matching the selected tool schema.' });
  }
  const input = args as Input;
  const source = input.table ? loadInline(input.table, limits) : await loadCsv(input.jiniAttachmentId!, input.delimiter, metadata, limits);
  if (!source.ok) return source;
  if (name === 'table_describe') return { ok: true as const, value: describe(source.value) };
  const result = transform(name, source.value, input);
  if (!result.ok) return result;
  return { ok: true as const, value: preview(result.value, limits) };
}

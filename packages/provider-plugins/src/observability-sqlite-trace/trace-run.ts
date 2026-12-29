import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { singleTraceSelector } from './trace-selector.js';
import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import type { SqliteTraceDatabase, SqliteTraceRow } from './contract.js';
import {
  readTraceMemory, readTraceTimeline, type TraceContinuation, type TraceMemoryView, type TraceTimeline, type TraceTimelineEvent, type TraceTimelineSelector,
} from './reader.js';
import { TIMING_OPTIONS, TIMING_USAGE, timingReport, type TimingInvocation } from './trace-run-timings.js';
import { checkTraceSchema } from './node-database.js';
import { TraceTimingError } from './timings.js';

const USAGE = `Usage: node trace-run.mjs <trace.sqlite> (--incident <id> | --run <id> | --trace <id>) [--memory] [--json]\n       ${TIMING_USAGE}`;

/** The CLI's own usage failure: fixed copy a user can paste into an issue, kept apart from caught raw errors. */
class TraceCliUsageError extends Error {
  constructor(message: string, readonly code = 'sqlite_trace_cli_usage') {
    super(message);
  }
}

function traceSelectors({ incident = [], run = [], trace = [] }: { incident?: string[]; run?: string[]; trace?: string[] }): TraceTimelineSelector[] {
  return [
    ...incident.map(incidentId => ({ incidentId })),
    ...run.map(runId => ({ runId })),
    ...trace.map(traceId => ({ traceId })),
  ];
}

function parseInvocation() {
  const { values, positionals } = parseArgs({
    options: {
      incident: { type: 'string', multiple: true },
      run: { type: 'string', multiple: true },
      trace: { type: 'string', multiple: true },
      memory: { type: 'boolean' },
      json: { type: 'boolean' },
      ...TIMING_OPTIONS,
    },
    allowPositionals: true,
  });
  const selectors = traceSelectors(values);
  const by = singleTraceSelector(selectors);
  const [path] = positionals;
  const report = Boolean(values.timings) || Boolean(values.slowest);
  // Exactly one thing to show: one selected trace, or one of the two reports.
  const chosen = [selectors.length > 0, values.timings, values.slowest].filter(Boolean).length;
  if (!path || positionals.length !== 1 || chosen !== 1 || (!report && !by)) {
    throw new TraceCliUsageError(USAGE);
  }
  return { path, by, report, values, json: values.json ?? false, memory: values.memory ?? false };
}

function eventDetails(event: TraceTimelineEvent) {
  switch (event.kind) {
    case 'turn': return { name: event.model ?? 'model', mark: event.error_message != null || event.error_code != null ? '[ERROR]' : '' };
    case 'tool_call': return { name: event.name, mark: event.is_error === 1 ? '[ERROR]' : '' };
    case 'span': return { name: event.name, mark: event.failed === 1 ? '[ERROR]' : '' };
    case 'error': return { name: event.operation, mark: `[ERROR ${String(event.error_id)}] ${String(event.message)}` };
  }
}

function formatTime(value: unknown): string {
  if (typeof value !== 'number') return 'unknown-time';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'unknown-time' : date.toISOString();
}

function formatDuration(start: unknown, end: unknown): string {
  return typeof start === 'number' && typeof end === 'number' ? `${end - start}ms` : '-';
}

function formatEvent(event: TraceTimelineEvent): string {
  const start = event.kind === 'error' ? event.occurred_at : event.started_at;
  const { name, mark } = eventDetails(event);
  const duration = formatDuration(start, event.ended_at);
  const line = `${formatTime(start)} ${event.kind} ${String(name)} ${duration} ${mark}`;
  // Stored names and messages may contain newlines or terminal control characters.
  return line.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').trimEnd();
}

async function readFile<T>(path: string, work: (db: Pick<SqliteTraceDatabase, 'query'>) => Promise<T>): Promise<T> {
  if (!existsSync(path)) throw new TraceCliUsageError(`Trace file not found: ${path}`, 'sqlite_trace_file_not_found');
  const sqlite = new DatabaseSync(path, { readOnly: true });
  try {
    // Keep all of the reader's queries on one snapshot while the app can still write.
    // A live app can hold the file briefly; wait for it, as the timing reports do, instead of failing.
    sqlite.exec('PRAGMA busy_timeout = 5000; PRAGMA temp_store = FILE; BEGIN');
    checkTraceSchema(sqlite, 'reader');
    const db: Pick<SqliteTraceDatabase, 'query'> = {
      query: ({ sql, params = [] }) => sqlite.prepare(sql).all(...params),
    };
    return await work(db);
  } finally {
    sqlite.close();
  }
}

function formatBytes(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '-';
  let scaled = value;
  let unit = 'B';
  for (const next of ['KB', 'MB', 'GB']) {
    if (scaled < 1000) break;
    scaled /= 1000;
    unit = next;
  }
  return unit === 'B' ? `${scaled} B` : `${scaled.toFixed(1)} ${unit}`;
}

function attributeNumber(row: SqliteTraceRow, name: string): number | undefined {
  try {
    const parsed: unknown = JSON.parse(String(row.attributes ?? '{}'));
    const value = (parsed as Record<string, unknown>)[name];
    return typeof value === 'number' ? value : undefined;
  } catch { return undefined; }
}

interface MemoryLine { readonly at: number | null; readonly text: string }

function sampleLine(row: SqliteTraceRow): MemoryLine {
  const parts = [`sample ${String(row.role)}/${String(row.pid)}`, `rss ${formatBytes(row.rss)}`];
  const fields: readonly [string, string][] = [
    ['heap', 'heap_used'], ['external', 'external'], ['buffers', 'array_buffers'],
    ['sqlite', 'sqlite_memory_used'], ['eventlog', 'event_log_retained_bytes'],
  ];
  for (const [label, column] of fields) if (row[column] != null) parts.push(`${label} ${formatBytes(row[column])}`);
  if (row.run_id != null) parts.push(`run ${String(row.run_id)}`);
  if (row.turn_id != null) parts.push(`turn ${String(row.turn_id)}`);
  return { at: typeof row.ts === 'number' ? row.ts : null, text: `${formatTime(row.ts)} ${parts.join(' ')}` };
}

function turnLine(row: SqliteTraceRow): MemoryLine {
  const parts = [`turn ${String(row.turn_id)}`, `events_json ${formatBytes(row.events_json_bytes)}`,
    `raw ${formatBytes(row.raw_bytes)} in ${String(row.raw_frames ?? '-')} frames`];
  return { at: typeof row.started_at === 'number' ? row.started_at : null, text: `${formatTime(row.started_at)} ${parts.join(' ')}` };
}

function toolLine(row: SqliteTraceRow): MemoryLine {
  const parts = [`tool ${String(row.name)}`, `in ${formatBytes(row.input_bytes)}`, `out ${formatBytes(row.output_bytes)}`];
  if (row.image_count != null) parts.push(`images ${String(row.image_count)} (${formatBytes(row.image_bytes)})`);
  if (row.is_error === 1) parts.push('[ERROR]');
  return { at: typeof row.started_at === 'number' ? row.started_at : null, text: `${formatTime(row.started_at)} ${parts.join(' ')}` };
}

function budgetLine(row: SqliteTraceRow): MemoryLine {
  const original = attributeNumber(row, 'budget.original_bytes');
  const kept = attributeNumber(row, 'budget.kept_bytes');
  const text = `${String(row.name)} kept ${formatBytes(kept)} of ${formatBytes(original)}`;
  return { at: typeof row.started_at === 'number' ? row.started_at : null, text: `${formatTime(row.started_at)} budget ${text}` };
}

function errorLine(row: SqliteTraceRow): MemoryLine {
  const code = row.code == null ? '' : ` [${String(row.code)}]`;
  const text = `${String(row.operation)}${code} [${String(row.error_id)}] ${String(row.message)}`;
  return { at: typeof row.occurred_at === 'number' ? row.occurred_at : null, text: `${formatTime(row.occurred_at)} error ${text}` };
}

type Collection<Key extends string, Row> = Readonly<Record<Key, readonly Row[]>> & {
  readonly continuation?: TraceContinuation<Key>;
};

async function* sectionRows<Key extends string, Row>(
  key: Key, first: Collection<Key, Row>, read: (cursor: TraceContinuation<Key>) => Promise<Collection<Key, Row>>,
): AsyncGenerator<Row> {
  let page = first;
  while (true) {
    yield* page[key];
    const cursor = page.continuation?.[key];
    // Advance only this section so JSON can finish one array at a time.
    if (cursor === undefined) return;
    page = await read({ [key]: cursor } as TraceContinuation<Key>);
  }
}

function timelineSections(first: TraceTimeline, read: (cursor: NonNullable<TraceTimeline['continuation']>) => Promise<TraceTimeline>) {
  return {
    traces: sectionRows<'traces', string>('traces', first, read),
    run: sectionRows<'run', SqliteTraceRow>('run', first, read),
    events: sectionRows<'events', TraceTimelineEvent>('events', first, read),
  };
}

function memorySections(first: TraceMemoryView, read: (cursor: NonNullable<TraceMemoryView['continuation']>) => Promise<TraceMemoryView>) {
  return {
    traces: sectionRows<'traces', string>('traces', first, read),
    run: sectionRows<'run', SqliteTraceRow>('run', first, read),
    turns: sectionRows<'turns', SqliteTraceRow>('turns', first, read),
    toolCalls: sectionRows<'toolCalls', SqliteTraceRow>('toolCalls', first, read),
    samples: sectionRows<'samples', SqliteTraceRow>('samples', first, read),
    budgets: sectionRows<'budgets', SqliteTraceRow>('budgets', first, read),
    errors: sectionRows<'errors', SqliteTraceRow>('errors', first, read),
  };
}

async function* toMemoryLines(rows: AsyncIterable<SqliteTraceRow>, format: (row: SqliteTraceRow) => MemoryLine) {
  for await (const row of rows) yield format(row);
}

function earliestLine(heads: readonly IteratorResult<MemoryLine, void>[]) {
  let earliest: { index: number; line: MemoryLine } | undefined;
  for (const [index, head] of heads.entries()) {
    if (head.done) continue;
    const at = head.value.at ?? Infinity;
    // Keep source order for ties and include rows with no timestamp at the end.
    if (earliest === undefined || at < (earliest.line.at ?? Infinity)) {
      earliest = { index, line: head.value };
    }
  }
  return earliest;
}

function cleanLine(text: string): string {
  return text.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ');
}

/** Every memory row on one clock: samples and payload sizes interleaved with the events they explain. */
async function printMemoryRows(sections: ReturnType<typeof memorySections>): Promise<void> {
  const sources = [
    toMemoryLines(sections.samples, sampleLine), toMemoryLines(sections.turns, turnLine),
    toMemoryLines(sections.toolCalls, toolLine), toMemoryLines(sections.budgets, budgetLine),
    toMemoryLines(sections.errors, errorLine),
  ];
  const heads = await Promise.all(sources.map(source => source.next()));
  for (let head = earliestLine(heads); head; head = earliestLine(heads)) {
    await writeOutput(`${cleanLine(head.line.text)}\n`);
    heads[head.index] = await sources[head.index]!.next();
  }
}

class TraceOutputError extends Error {
  readonly code = 'sqlite_trace_output_failed';
  constructor(cause: Error) { super('Could not write the SQLite trace to stdout.', { cause }); }
}

/** The CLI's own output channels: a CLI writes to its streams, not to a logger. */
function writeOutput(text: string): Promise<void> {
  // Await the write callback so stdout cannot queue the remaining history behind a slow consumer.
  return new Promise((resolve, reject) => {
    process.stdout.write(text, error => error ? reject(new TraceOutputError(error)) : resolve());
  });
}

async function writeJsonArray(name: string, rows: AsyncIterable<unknown>): Promise<void> {
  await writeOutput(`  "${name}": [`);
  let separator = '\n';
  for await (const row of rows) {
    const text = JSON.stringify(row, null, 2).replace(/^/gm, '    ');
    await writeOutput(separator + text);
    separator = ',\n';
  }
  await writeOutput(separator === '\n' ? ']' : '\n  ]');
}

async function writeJson(fields: Record<string, AsyncIterable<unknown>>, notice: string | undefined): Promise<void> {
  let separator = '{\n';
  for (const [name, rows] of Object.entries(fields)) {
    await writeOutput(separator);
    await writeJsonArray(name, rows);
    separator = ',\n';
  }
  if (notice !== undefined) await writeOutput(`${separator}  "notice": ${JSON.stringify(notice)}`);
  await writeOutput('\n}\n');
}

async function printRuns(run: AsyncIterable<SqliteTraceRow>): Promise<void> {
  for await (const row of run) {
    const text = `run ${String(row.run_id)} model=${String(row.model ?? 'unknown')} ${String(row.summary ?? 'no terminal outcome')}`;
    await writeOutput(`${cleanLine(text)}\n`);
  }
}

async function printTimeline(db: Pick<SqliteTraceDatabase, 'query'>, by: TraceTimelineSelector, json: boolean): Promise<void> {
  const first = await readTraceTimeline({ db, by });
  const sections = timelineSections(first, continuation => readTraceTimeline({ db, by }, {}, { continuation }));
  // JSON keeps its historical arrays while text interleaves the event lines.
  if (json) { await writeJson(sections, first.notice); return; }
  await printRuns(sections.run);
  for await (const event of sections.events) await writeOutput(`${formatEvent(event)}\n`);
  if (first.notice !== undefined) await writeOutput(`${first.notice}\n`);
}

async function printMemory(db: Pick<SqliteTraceDatabase, 'query'>, by: TraceTimelineSelector, json: boolean): Promise<void> {
  const first = await readTraceMemory({ db, by });
  const sections = memorySections(first, continuation => readTraceMemory({ db, by }, {}, { continuation }));
  // JSON keeps its historical arrays while text interleaves the event lines.
  if (json) { await writeJson(sections, first.notice); return; }
  await printRuns(sections.run);
  await printMemoryRows(sections);
  if (first.notice !== undefined) await writeOutput(`${first.notice}\n`);
}

async function printReport(invocation: TimingInvocation): Promise<void> {
  let text: string;
  try { text = await timingReport(invocation); } catch (error) {
    // A bad flag value is a usage failure with its own text.
    if (error instanceof TypeError) throw new TraceCliUsageError(`${error.message}\n${USAGE}`);
    throw error;
  }
  await writeOutput(text);
}

async function main(): Promise<void> {
  const { path, by, report, values, json, memory } = parseInvocation();
  if (report) { await printReport({ path, values, json }); return; }
  const print = memory ? printMemory : printTimeline;
  await readFile(path, db => print(db, by!, json));
}

// The write callback reports the same stream error to the awaiting caller.
process.stdout.on('error', () => {});

// node:sqlite's `errstr` is SQLite's fixed text for a result code, so it never carries row data.
function sqliteDetail(error: unknown): string {
  const { errcode, errstr } = (error ?? {}) as { errcode?: unknown; errstr?: unknown };
  return typeof errcode === 'number' && typeof errstr === 'string' ? ` sqlite ${errcode}: ${errstr}` : '';
}

try {
  await main();
} catch (error) {
  const text = error instanceof TraceCliUsageError || error instanceof TraceOutputError || error instanceof TraceTimingError
    ? `[${error.code}] ${error.message}` : `${describeErrorForLog({ err: error })}${sqliteDetail(error)}`;
  process.stderr.write(`${text}\n`);
  process.exitCode = 1;
}

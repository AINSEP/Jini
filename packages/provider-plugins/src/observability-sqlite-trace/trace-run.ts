import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { singleTraceSelector } from './trace-selector.js';
import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import type { SqliteTraceDatabase, SqliteTraceRow } from './contract.js';
import {
  readTraceMemory, readTraceTimeline, type TraceMemoryView, type TraceTimelineEvent, type TraceTimelineSelector,
} from './reader.js';

const USAGE = 'Usage: node trace-run.mjs <trace.sqlite> (--incident <id> | --run <id> | --trace <id>) [--memory] [--json]';

/** The CLI's own usage failure: fixed copy a user can paste into an issue, kept apart from caught raw errors. */
class TraceCliUsageError extends Error {
  readonly usage: string;

  constructor({ usage }: { usage: string }) {
    super(usage);
    this.usage = usage;
  }
}

function parseInvocation() {
  const { values, positionals } = parseArgs({
    options: {
      incident: { type: 'string', multiple: true },
      run: { type: 'string', multiple: true },
      trace: { type: 'string', multiple: true },
      memory: { type: 'boolean' },
      json: { type: 'boolean' },
    },
    allowPositionals: true,
  });
  const selectors: TraceTimelineSelector[] = [
    ...(values.incident ?? []).map(incidentId => ({ incidentId })),
    ...(values.run ?? []).map(runId => ({ runId })),
    ...(values.trace ?? []).map(traceId => ({ traceId })),
  ];
  const by = singleTraceSelector(selectors);
  const [path] = positionals;
  if (!path || positionals.length !== 1 || !by) {
    throw new TraceCliUsageError({ usage: USAGE });
  }
  return { path, by, json: values.json ?? false, memory: values.memory ?? false };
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
  if (!existsSync(path)) throw new TraceCliUsageError({ usage: `Trace file not found: ${path}` });
  const sqlite = new DatabaseSync(path, { readOnly: true });
  try {
    // Keep all of the reader's queries on one snapshot while the app can still write.
    sqlite.exec('BEGIN');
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

interface MemoryLine { readonly at: number | null; readonly order: number; readonly text: string }

function sampleLine(row: SqliteTraceRow): MemoryLine {
  const parts = [`sample ${String(row.role)}/${String(row.pid)}`, `rss ${formatBytes(row.rss)}`];
  const fields: readonly [string, string][] = [
    ['heap', 'heap_used'], ['external', 'external'], ['buffers', 'array_buffers'],
    ['sqlite', 'sqlite_memory_used'], ['eventlog', 'event_log_retained_bytes'],
  ];
  for (const [label, column] of fields) if (row[column] != null) parts.push(`${label} ${formatBytes(row[column])}`);
  if (row.run_id != null) parts.push(`run ${String(row.run_id)}`);
  if (row.turn_id != null) parts.push(`turn ${String(row.turn_id)}`);
  return { at: typeof row.ts === 'number' ? row.ts : null, order: 0, text: `${formatTime(row.ts)} ${parts.join(' ')}` };
}

function turnLine(row: SqliteTraceRow): MemoryLine {
  const parts = [`turn ${String(row.turn_id)}`, `events_json ${formatBytes(row.events_json_bytes)}`,
    `raw ${formatBytes(row.raw_bytes)} in ${String(row.raw_frames ?? '-')} frames`];
  return { at: typeof row.started_at === 'number' ? row.started_at : null, order: 1, text: `${formatTime(row.started_at)} ${parts.join(' ')}` };
}

function toolLine(row: SqliteTraceRow): MemoryLine {
  const parts = [`tool ${String(row.name)}`, `in ${formatBytes(row.input_bytes)}`, `out ${formatBytes(row.output_bytes)}`];
  if (row.image_count != null) parts.push(`images ${String(row.image_count)} (${formatBytes(row.image_bytes)})`);
  if (row.is_error === 1) parts.push('[ERROR]');
  return { at: typeof row.started_at === 'number' ? row.started_at : null, order: 2, text: `${formatTime(row.started_at)} ${parts.join(' ')}` };
}

function budgetLine(row: SqliteTraceRow): MemoryLine {
  const original = attributeNumber(row, 'budget.original_bytes');
  const kept = attributeNumber(row, 'budget.kept_bytes');
  const text = `${String(row.name)} kept ${formatBytes(kept)} of ${formatBytes(original)}`;
  return { at: typeof row.started_at === 'number' ? row.started_at : null, order: 3, text: `${formatTime(row.started_at)} budget ${text}` };
}

function errorLine(row: SqliteTraceRow): MemoryLine {
  const code = row.code == null ? '' : ` [${String(row.code)}]`;
  const text = `${String(row.operation)}${code} [${String(row.error_id)}] ${String(row.message)}`;
  return { at: typeof row.occurred_at === 'number' ? row.occurred_at : null, order: 4, text: `${formatTime(row.occurred_at)} error ${text}` };
}

/** Every memory row on one clock: samples and payload sizes interleaved with the events they explain. */
function memoryLines(view: TraceMemoryView): MemoryLine[] {
  return [
    ...view.samples.map(sampleLine),
    ...view.turns.map(turnLine),
    ...view.toolCalls.map(toolLine),
    ...view.budgets.map(budgetLine),
    ...view.errors.map(errorLine),
  ].sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity) || a.order - b.order)
    .map(line => ({ ...line, text: line.text.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ') }));
}

/** The CLI's own output channels: a CLI writes to its streams, not to a logger. */
function printLine({ text }: { text: string }): void {
  process.stdout.write(`${text}\n`);
}

function printFailure({ text }: { text: string }): void {
  process.stderr.write(`${text}\n`);
}

function printRuns(run: readonly SqliteTraceRow[]): void {
  for (const row of run) {
    const text = `run ${String(row.run_id)} model=${String(row.model ?? 'unknown')} ${String(row.summary ?? 'no terminal outcome')}`;
    printLine({ text: text.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ') });
  }
}

async function main(): Promise<void> {
  const { path, by, json, memory } = parseInvocation();
  if (memory) {
    const view = await readFile(path, db => readTraceMemory({ db, by }));
    if (json) { printLine({ text: JSON.stringify(view, null, 2) }); return; }
    printRuns(view.run);
    for (const line of memoryLines(view)) printLine({ text: line.text });
    if (view.notice !== undefined) printLine({ text: view.notice });
    return;
  }
  const timeline = await readFile(path, db => readTraceTimeline({ db, by }));
  if (json) { printLine({ text: JSON.stringify(timeline, null, 2) }); return; }
  printRuns(timeline.run);
  for (const event of timeline.events) printLine({ text: formatEvent(event) });
  if (timeline.notice !== undefined) printLine({ text: timeline.notice });
}

try {
  await main();
} catch (error) {
  printFailure({ text: error instanceof TraceCliUsageError ? error.usage : describeErrorForLog({ err: error }) });
  process.exitCode = 1;
}

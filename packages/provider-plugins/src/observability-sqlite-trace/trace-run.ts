import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import type { SqliteTraceDatabase } from './contract.js';
import { readTraceTimeline, type TraceTimelineEvent, type TraceTimelineSelector } from './reader.js';

const USAGE = 'Usage: node trace-run.mjs <trace.sqlite> (--incident <id> | --run <id> | --trace <id>) [--json]';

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
      json: { type: 'boolean' },
    },
    allowPositionals: true,
  });
  const selectors: TraceTimelineSelector[] = [
    ...(values.incident ?? []).map(incidentId => ({ incidentId })),
    ...(values.run ?? []).map(runId => ({ runId })),
    ...(values.trace ?? []).map(traceId => ({ traceId })),
  ];
  const [by] = selectors;
  const [path] = positionals;
  if (!path || positionals.length !== 1 || !by || selectors.length !== 1 || Object.values(by).includes('')) {
    throw new TraceCliUsageError({ usage: USAGE });
  }
  return { path, by, json: values.json ?? false };
}

function turnDetails(event: TraceTimelineEvent) {
  return { name: event.model ?? 'model', mark: event.error_message != null || event.error_code != null ? '[ERROR]' : '' };
}

function eventDetails(event: TraceTimelineEvent) {
  switch (event.kind) {
    case 'run_activity': return { name: event.label,
      mark: [event.tool_call_id, event.wrapper_id, event.card_id, event.policy, event.actor, event.decision, event.attachment_count].filter(value => value != null).join(' ') };
    case 'turn': return turnDetails(event);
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
  const start = event.kind === 'error' || event.kind === 'run_activity' ? event.occurred_at : event.started_at;
  const { name, mark } = eventDetails(event);
  const duration = formatDuration(start, event.ended_at);
  const line = `${formatTime(start)} ${event.kind} ${String(name)} ${duration} ${mark}`;
  // Stored names and messages may contain newlines or terminal control characters.
  return line.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ').trimEnd();
}

async function readFileTimeline(path: string, by: TraceTimelineSelector) {
  if (!existsSync(path)) throw new TraceCliUsageError({ usage: `Trace file not found: ${path}` });
  const sqlite = new DatabaseSync(path, { readOnly: true });
  try {
    // Keep all of the reader's queries on one snapshot while the app can still write.
    sqlite.exec('BEGIN');
    const db: Pick<SqliteTraceDatabase, 'query'> = {
      query: ({ sql, params = [] }) => sqlite.prepare(sql).all(...params),
    };
    return await readTraceTimeline({ db, by });
  } finally {
    sqlite.close();
  }
}

/** The CLI's own output channels: a CLI writes to its streams, not to a logger. */
function printLine({ text }: { text: string }): void {
  process.stdout.write(`${text}\n`);
}

function printFailure({ text }: { text: string }): void {
  process.stderr.write(`${text}\n`);
}

async function main(): Promise<void> {
  const { path, by, json } = parseInvocation();
  const timeline = await readFileTimeline(path, by);
  if (json) {
    printLine({ text: JSON.stringify(timeline, null, 2) });
    return;
  }
  for (const event of timeline.events) printLine({ text: formatEvent(event) });
  for (const run of timeline.run) {
    if (typeof run.outcome_label === 'string') printLine({ text: run.outcome_label });
  }
  if (timeline.notice !== undefined) printLine({ text: timeline.notice });
}

try {
  await main();
} catch (error) {
  printFailure({ text: error instanceof TraceCliUsageError ? error.usage : describeErrorForLog({ err: error }) });
  process.exitCode = 1;
}

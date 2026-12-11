import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import type { SqliteTraceDatabase } from './contract.js';
import { readTraceTimeline, type TraceTimelineEvent, type TraceTimelineSelector } from './reader.js';

const USAGE = 'Usage: node trace-run.mjs <trace.sqlite> (--incident <id> | --run <id> | --trace <id>) [--json]';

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
    throw new Error(USAGE);
  }
  return { path, by, json: values.json ?? false };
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

async function readFileTimeline(path: string, by: TraceTimelineSelector) {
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

async function main(): Promise<void> {
  const { path, by, json } = parseInvocation();
  const timeline = await readFileTimeline(path, by);
  if (json) {
    console.log(JSON.stringify(timeline, null, 2));
    return;
  }
  for (const event of timeline.events) console.log(formatEvent(event));
  if (timeline.message !== undefined) console.log(timeline.message);
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

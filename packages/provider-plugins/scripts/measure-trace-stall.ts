import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';
import { openDefaultLocalTrace } from '../src/observability-sqlite-trace/default.js';
import { openSqliteTraceDatabase, openSqliteTraceReadConnection } from '../src/observability-sqlite-trace/load.js';

const MAX_BYTES = 250 * 1024 * 1024;
const ROUNDS = 60;

function openTrace(dataDir: string, path: string) {
  const trace = openDefaultLocalTrace({ appName: 'measurement', dataDir }, {
    path, open: openSqliteTraceDatabase, openReader: openSqliteTraceReadConnection,
    retention: { maxBytes: MAX_BYTES }, appVersion: '1',
  });
  if (!trace) throw new Error('Could not open the measurement trace.');
  return trace;
}

function fill(path: string) {
  using db = new DatabaseSync(path);
  const insert = db.prepare(`WITH RECURSIVE sample(n) AS (
    SELECT 1 UNION ALL SELECT n + 1 FROM sample WHERE n < 64
  ) INSERT INTO errors (app, scenario, "commit", error_id, operation, message, occurred_at)
    SELECT 'measurement', 'default', 'unknown', ? || ':' || n, 'request', ?, ? - n FROM sample`);
  const sample = 'synthetic diagnostic '.repeat(389);
  let round = 0;
  while (statSync(path).size < MAX_BYTES) {
    insert.run(String(round++), sample, Date.now());
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  }
  return statSync(path).size;
}

type Trace = ReturnType<typeof openTrace>;

async function readOverview(trace: Trace) {
  await Promise.all([
    trace.timings.readTimings({ limit: 20 }),
    trace.timings.readErrorGroups({ limit: 20 }),
    trace.timings.readAiTotals({ limit: 20 }),
    trace.timings.readJobTotals({}),
  ]);
}

async function writeTraffic(trace: Trace) {
  for (let round = 0; round < ROUNDS * 4; round += 1) {
    const span = trace.observability.trackOperation({ name: 'measurement.read' });
    span.end({ outcome: 'succeeded', failed: false });
    await pause(10);
  }
}

async function measure(trace: Trace, bytes: number) {
  const delay = monitorEventLoopDelay({ resolution: 1 });
  delay.enable();
  try {
    await pause(10);
    const traffic = writeTraffic(trace);
    for (let round = 0; round < ROUNDS; round += 1) {
      await readOverview(trace);
      await pause(20);
    }
    await traffic;
  } finally {
    delay.disable();
  }
  process.stdout.write(JSON.stringify({ bytes, overviewReads: ROUNDS, normalWrites: ROUNDS * 4,
    longestStallMs: Math.round(delay.max / 1e3) / 1e3 }) + '\n');
}

const dataDir = mkdtempSync(join(process.cwd(), '.trace-measure-'));
const path = join(dataDir, 'measurement.sqlite');
try {
  const seed = openTrace(dataDir, path);
  await seed.open();
  await seed.close();
  const bytes = fill(path);
  const trace = openTrace(dataDir, path);
  try {
    await trace.open();
    await measure(trace, bytes);
  } finally {
    await trace.close();
  }
} finally {
  rmSync(dataDir, { recursive: true, force: true });
}

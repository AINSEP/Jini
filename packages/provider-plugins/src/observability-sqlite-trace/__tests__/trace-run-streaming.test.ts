import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { migrate } from '../schema.js';
import { openTestTraceDatabase } from './trace-database.js';

const cli = fileURLToPath(new URL('../trace-run.ts', import.meta.url));
const measureWrites = `
  let largest = 0;
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...args) => {
    largest = Math.max(largest, Buffer.byteLength(chunk));
    return write(chunk, ...args);
  };
  process.on('exit', () => console.error('largest-write=' + largest));
`;
const reportPeak = 'process.on("exit", () => console.error("peak-kib=" + process.resourceUsage().maxRSS))';

async function buildHistory(path: string, count: number) {
  using database = openTestTraceDatabase(path);
  await migrate({ db: database.db });
  await database.db.run({ sql: `
    WITH RECURSIVE history(i) AS (VALUES (0) UNION ALL SELECT i + 1 FROM history WHERE i + 1 < ?)
    INSERT INTO turns (app, scenario, "commit", trace_id, turn_id, started_at, input_text)
      SELECT 'app', 'test', 'v1', 'trace', printf('turn-%06d', i), 42, hex(zeroblob(4096)) FROM history
  `, params: [count] });
}

// Left to adapt, V8 resizes its young generation from allocation speed, so peak RSS followed GC timing
// more than what the reader retains: an unchanged reader measured anywhere from 0 to 96 MiB above the
// baseline. A fixed size holds the spread to a few MiB.
const fixedYoungGeneration = ['--min-semi-space-size=8', '--max-semi-space-size=8'];

async function inspectHistory(path: string) {
  const child = spawn(process.execPath, [...fixedYoungGeneration, '--import', 'tsx', '--import', `data:text/javascript,${reportPeak}`,
    cli, path, '--trace', 'trace', '--json'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const closed = once(child, 'close');
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  let count = 0;
  for await (const line of createInterface({ input: child.stdout })) {
    const id = /"turn_id": "turn-(\d+)"/.exec(line)?.[1];
    if (id === undefined) continue;
    if (Number(id) !== count) throw new Error(`Expected turn ${count} but received ${id}.`);
    count++;
  }
  expect(await closed, stderr).toEqual([0, null]);
  const peakKiB = Number(/peak-kib=(\d+)/.exec(stderr)?.[1]);
  expect(peakKiB).toBeGreaterThan(0);
  return { count, peakKiB };
}

it('serializes the full JSON history within a bounded increase in peak RSS', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trace-cli-stream-'));
  try {
    const small = join(directory, 'short.sqlite');
    const large = join(directory, 'long.sqlite');
    await buildHistory(small, 100);
    await buildHistory(large, 8_000);
    const baseline = await inspectHistory(small);
    const history = await inspectHistory(large);
    expect(baseline.count).toBe(100);
    expect(history.count).toBe(8_000);
    expect(history.peakKiB - baseline.peakKiB).toBeLessThan(64 * 1024);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 30_000);

function runMemoryCli(path: string, ...flags: string[]) {
  return promisify(execFile)(process.execPath, ['--import', 'tsx', '--import', `data:text/javascript,${encodeURIComponent(measureWrites)}`,
    cli, path, '--run', 'run', '--memory', ...flags]);
}

it('interleaves memory lines across pages and keeps the JSON sections intact', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trace-cli-order-'));
  try {
    const path = join(directory, 'ordered.sqlite');
    await buildHistory(path, 101);
    using database = openTestTraceDatabase(path);
    await database.db.exec({ sql: `
      INSERT INTO runs (app, scenario, "commit", trace_id, run_id, parent_trace_id)
        VALUES ('app', 'test', 'v1', 'resumed', 'run', 'trace');
      INSERT INTO resource_samples (app, scenario, "commit", trace_id, ts, role, pid, rss)
        VALUES ('app', 'test', 'v1', 'resumed', 42, 'daemon', 1, 512);
      INSERT INTO tool_calls (app, scenario, "commit", trace_id, turn_id, tool_call_id, name, started_at)
        VALUES ('app', 'test', 'v1', 'resumed', 'turn-000100', 'tool', 'lookup', 42);
      INSERT INTO spans (app, scenario, "commit", trace_id, span_id, kind, name, started_at)
        VALUES ('app', 'test', 'v1', 'resumed', 'span', 'budget', 'budget.test', 42);
      INSERT INTO errors (app, scenario, "commit", trace_id, error_id, operation, message, occurred_at)
        VALUES ('app', 'test', 'v1', 'resumed', 'incident', 'test', 'recorded', 42);
      INSERT INTO turns (app, scenario, "commit", trace_id, turn_id)
        VALUES ('app', 'test', 'v1', 'resumed', 'undated');
    ` });
    const { stdout: human } = await runMemoryCli(path);
    expect(human.trimEnd().split('\n').map(line => line.split(' ').slice(1, 3).join(' '))).toEqual([
      'run model=unknown', 'sample daemon/1',
      ...Array.from({ length: 101 }, (_, i) => `turn turn-${String(i).padStart(6, '0')}`),
      'tool lookup', 'budget budget.test', 'error test', 'turn undated',
    ]);
    const { stdout: json, stderr } = await runMemoryCli(path, '--json');
    const largestWrite = Number(/largest-write=(\d+)/.exec(stderr)?.[1]);
    expect(largestWrite).toBeGreaterThan(0);
    expect(largestWrite).toBeLessThan(4096);
    const view = JSON.parse(json);
    expect(view.traces).toEqual(['resumed', 'trace']);
    expect(view.turns.map((row: { turn_id: string }) => row.turn_id)).toEqual([
      ...Array.from({ length: 101 }, (_, i) => `turn-${String(i).padStart(6, '0')}`), 'undated',
    ]);
    expect(view).toMatchObject({
      samples: [{ rss: 512 }], toolCalls: [{ name: 'lookup' }], budgets: [{ name: 'budget.test' }],
      errors: [{ error_id: 'incident' }],
    });
    expect(view).not.toHaveProperty('continuation');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('waits for a live writer to release the trace file', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trace-cli-busy-'));
  try {
    const path = join(directory, 'live.sqlite');
    await buildHistory(path, 1);
    const writer = new DatabaseSync(path);
    // Rollback-journal mode makes the writer's lock block readers, deterministically.
    writer.exec('PRAGMA journal_mode = DELETE; BEGIN EXCLUSIVE');
    const release = setTimeout(() => writer.exec('COMMIT'), 2_500);
    try {
      const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', cli, path, '--trace', 'trace']);
      expect(stdout).toContain('turn model');
    } finally {
      clearTimeout(release);
      writer.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 20_000);

it('names the SQLite result when the trace file cannot be read', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trace-cli-error-'));
  try {
    const path = join(directory, 'not-a-database.sqlite');
    writeFileSync(path, 'plain text '.repeat(100));
    await expect(promisify(execFile)(process.execPath, ['--import', 'tsx', cli, path, '--run', 'run']))
      .rejects.toMatchObject({ stderr: expect.stringContaining('sqlite 26: file is not a database') });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

import { expect, it } from 'vitest';
import { readTraceMemory, readTraceTimeline } from '../reader.js';
import { migrate } from '../schema.js';
import { openTestTraceDatabase } from './trace-database.js';

it('bounds query results and continues across equal timestamps and resumed segments', async () => {
  using database = openTestTraceDatabase();
  await migrate({ db: database.db });
  await database.db.exec({ sql: `
    INSERT INTO runs (app, scenario, "commit", trace_id, run_id, parent_trace_id)
      VALUES ('app', 'test', 'v1', 'root', 'run', NULL), ('app', 'test', 'v1', 'resume', 'next', 'root');
    WITH RECURSIVE history(i) AS (VALUES (0) UNION ALL SELECT i + 1 FROM history WHERE i < 599)
    INSERT INTO turns (app, scenario, "commit", trace_id, turn_id, started_at)
      SELECT 'app', 'test', 'v1', CASE i % 2 WHEN 0 THEN 'root' ELSE 'resume' END,
        printf('turn-%04d', i / 2), 42 FROM history;
  ` });
  let peak = 0;
  const db = { async query(input: Parameters<typeof database.db.query>[0]) {
    const rows = await database.db.query(input);
    peak = Math.max(peak, rows.length);
    return rows;
  } };
  const input = { db, by: { runId: 'next' } };
  const first = await readTraceTimeline(input);
  expect(peak).toBeLessThanOrEqual(101);
  expect(first.traces).toEqual(['resume', 'root']);
  expect(first.events).toHaveLength(100);
  const timeline = [...first.events];
  let continuation = first.continuation;
  while (continuation) {
    const page = await readTraceTimeline(input, {}, { continuation });
    timeline.push(...page.events);
    continuation = page.continuation;
  }
  const expected = Array.from({ length: 600 }, (_, i) => [
    `turn-${String(Math.floor(i / 2)).padStart(4, '0')}`, i % 2 === 0 ? 'resume' : 'root',
  ]);
  expect(timeline.map(row => [row.turn_id, row.trace_id])).toEqual(expected);

  const memory = [];
  let memoryContinuation;
  do {
    const page = await readTraceMemory(input, {}, { continuation: memoryContinuation });
    memory.push(...page.turns);
    memoryContinuation = page.continuation;
  } while (memoryContinuation);
  expect(memory.map(row => [row.turn_id, row.trace_id])).toEqual(expected);
  expect(peak).toBeLessThanOrEqual(101);
});

it('continues metadata and events independently through a long resume chain', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  await migrate({ db });
  await db.exec({ sql: `
    WITH RECURSIVE history(i) AS (VALUES (0) UNION ALL SELECT i + 1 FROM history WHERE i < 219)
    INSERT INTO runs (app, scenario, "commit", trace_id, run_id, parent_trace_id, started_at)
      SELECT 'app', 'test', 'v1', printf('trace-%03d', i), printf('run-%03d', i),
        CASE WHEN i > 0 THEN printf('trace-%03d', i - 1) END, i FROM history;
    INSERT INTO turns (app, scenario, "commit", trace_id, turn_id, started_at, model)
      VALUES ('app', 'test', 'v1', 'trace-219', 'undated', NULL, 'model');
  ` });
  const input = { db, by: { runId: 'run-219' } };
  const first = await readTraceTimeline(input);
  expect(first.traces).toHaveLength(100);
  expect(first.run).toHaveLength(100);
  expect(first.events).toMatchObject([{ turn_id: 'undated' }]);
  expect(Object.keys(first.continuation ?? {})).toEqual(['traces', 'run']);
  const second = await readTraceTimeline(input, {}, { continuation: first.continuation });
  const third = await readTraceTimeline(input, {}, { continuation: second.continuation });
  expect(second.events).toEqual([]);
  expect(third.events).toEqual([]);
  expect(third.continuation).toBeUndefined();
  expect([...first.traces, ...second.traces, ...third.traces]).toEqual(
    Array.from({ length: 220 }, (_, i) => `trace-${String(i).padStart(3, '0')}`),
  );
  expect(third.run.at(-1)).toMatchObject({ trace_id: 'trace-219', model: 'model' });
  await expect(readTraceTimeline(input, {}, { continuation: { events: ['incomplete'] } })).rejects.toMatchObject({
    code: 'sqlite_trace_invalid_continuation', message: 'Invalid SQLite trace continuation for events.',
  });
});

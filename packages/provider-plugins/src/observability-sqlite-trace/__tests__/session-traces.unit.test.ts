import { createHash, createHmac } from 'node:crypto';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { SqliteTraceDatabase } from '../contract.js';
import { listSessionTraces, pruneCompletedTraces, readTraceMemory, readTraceTimeline } from '../reader.js';
import { migrate } from '../schema.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'a', scenario: 's', commit: 'c' };
const sessionId = "x' OR 1=1 --";
let db: SqliteTraceDatabase;
beforeEach(async () => {
  db = openTestTraceDatabase().db;
  await migrate({ db });
});
afterEach(async () => { await db.close({}); });

function retention() {
  return { db, tags, nowMs: 100, maxAgeMs: 50, maxBytes: 100, usedBytes: vi.fn(async () => 0) };
}

async function runs(count: number, end: number) {
  await db.run({ sql: `WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i < ?)
    INSERT INTO runs(app,scenario,"commit",trace_id,session_id,ended_at)
    SELECT 'a','s','c',printf('%04d',i),?,? FROM ids`, params: [count, sessionId, end] });
}

test('adds the session index to v1 files and binds a literal session within the full scope', async () => {
  await db.exec({ sql: 'DROP INDEX runs_by_session' });
  await migrate({ db });
  expect(await db.query({ sql: "SELECT name FROM pragma_index_info('runs_by_session') ORDER BY seqno" }))
    .toEqual(['app', 'scenario', 'commit', 'session_id', 'started_at', 'trace_id'].map(name => ({ name })));
  await db.run({ sql: `INSERT INTO runs(app,scenario,"commit",trace_id,run_id,session_id,started_at,input_text,parent_trace_id) VALUES
    ('a','s','c','z',NULL,?,NULL,'private',NULL),('a','s','c','b','r',?,2,'private','parent'),
    ('a','s','c','a',NULL,?,2,NULL,NULL),('a','s','c','parent',NULL,'other',4,NULL,NULL),
    ('a','s','c','d',NULL,?,3,NULL,NULL),('b','s','c','a',NULL,?,9,NULL,NULL),
    ('a','x','c','a',NULL,?,9,NULL,NULL),('a','s','x','a',NULL,?,9,NULL,NULL)`, params: Array(7).fill(sessionId) });
  const input = { db, tags, sessionId };
  const rows = [
    { traceId: 'd', runId: null, startedAt: 3, endedAt: null },
    { traceId: 'a', runId: null, startedAt: 2, endedAt: null },
    { traceId: 'b', runId: 'r', startedAt: 2, endedAt: null },
    { traceId: 'z', runId: null, startedAt: null, endedAt: null },
  ];
  expect(await listSessionTraces(input)).toEqual(rows);
  expect(await listSessionTraces(input, { limit: 1 })).toEqual(rows.slice(0, 1));
});

test('invalid scope and budgets fail before effects, bad measurements before deletion', async () => {
  const input = retention();
  const transaction = vi.spyOn(db, 'transaction');
  const query = vi.spyOn(db, 'query');
  for (const limit of [0, 201, 1.5]) await expect(listSessionTraces({ db, tags, sessionId }, { limit })).rejects.toThrow(RangeError);
  await expect(listSessionTraces({ db, tags, sessionId: ' ' })).rejects.toThrow(TypeError);
  await expect(listSessionTraces({ db, tags: { ...tags, commit: '' }, sessionId })).rejects.toThrow(TypeError);
  for (const bad of [{ maxBytes: 0 }, { nowMs: -1 }, { maxAgeMs: Infinity }, { maxBytes: 2 ** 53 }, { tags: { ...tags, app: '' } }]) {
    await expect(pruneCompletedTraces({ ...input, ...bad })).rejects.toThrow();
  }
  expect(input.usedBytes).not.toHaveBeenCalled();
  await expect(pruneCompletedTraces({ ...input, usedBytes: async () => -1 })).rejects.toThrow(RangeError);
  expect(transaction).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalled();
});

const groups = `
INSERT INTO runs(app,scenario,"commit",trace_id,ended_at,parent_trace_id) VALUES
 ('a','s','c','old',1,'boundary'),('a','s','x','old',1,NULL),('a','s','c','boundary',50,NULL),
 ('a','s','c','active',NULL,NULL),('a','s','c','t',1,NULL),('a','s','c','c',1,NULL),('a','s','c','s',1,NULL);
INSERT INTO turns(app,scenario,"commit",trace_id,turn_id,ended_at) VALUES
 ('a','s','c','old','1',1),('a','s','x','old','1',NULL),('a','s','c','t','1',NULL);
INSERT INTO tool_calls(app,scenario,"commit",trace_id,turn_id,tool_call_id,name,started_at,ended_at) VALUES
 ('a','s','c','old','1','1','tool',0,1),('a','s','c','c','1','2','tool',0,NULL);
INSERT INTO spans(app,scenario,"commit",trace_id,span_id,kind,name,started_at,ended_at) VALUES
 ('a','s','c','old','1','k','n',0,1),('a','s','c','s','2','k','n',0,NULL);
INSERT INTO errors(app,scenario,"commit",trace_id,error_id,operation,message,occurred_at) VALUES
 ('a','s','c','old','1','op','m',0),('a','s','c',NULL,'2','op','m',0),('a','s','c','orphan','3','op','m',0);
INSERT INTO resource_samples(app,scenario,"commit",ts,role,pid,trace_id) VALUES
 ('a','s','c',1,'app',1,'old'),('a','s','x',1,'app',1,'old'),
 ('a','s','c',1,'app',1,NULL),('a','s','c',1,'app',1,'active');`;

async function ids(table: string) {
  return (await db.query({ sql: `SELECT trace_id FROM ${table} ORDER BY trace_id` })).map(row => row.trace_id);
}

test('only deletes expired groups without open work, preserving other scopes and detached rows', async () => {
  await db.exec({ sql: groups });
  expect(await pruneCompletedTraces(retention())).toEqual({ removed: 1, overBudget: false });
  expect(await ids('runs')).toEqual(['active', 'boundary', 'c', 'old', 's', 't']);
  expect(await ids('turns')).toEqual(['old', 't']);
  expect(await ids('tool_calls')).toEqual(['c']);
  expect(await ids('spans')).toEqual(['s']);
  expect(await ids('errors')).toEqual([null, 'orphan']);
  expect(await ids('resource_samples')).toEqual([null, 'active', 'old']);
});

test('a mid-delete failure rolls back the whole group', async () => {
  await db.exec({ sql: groups + "CREATE TRIGGER stop BEFORE DELETE ON spans BEGIN SELECT RAISE(ABORT,'stop'); END;" });
  await expect(pruneCompletedTraces(retention())).rejects.toThrow('stop');
  expect(await ids('turns')).toEqual(['old', 'old', 't']);
  expect(await ids('tool_calls')).toEqual(['c', 'old']);
  expect(await ids('runs')).toContain('old');
});

test('pressure continues below max to 80 percent, oldest end then trace ID first', async () => {
  await runs(202, 90);
  await db.exec({ sql: "UPDATE runs SET ended_at = 80 WHERE trace_id = '0202'" });
  const usedBytes = vi.fn(async () => 80).mockResolvedValueOnce(120).mockResolvedValueOnce(90);
  expect(await pruneCompletedTraces({ ...retention(), usedBytes })).toEqual({ removed: 200, overBudget: false });
  expect(usedBytes).toHaveBeenCalledTimes(3);
  expect(await ids('runs')).toEqual(['0200', '0201']);
});

test('stops on an empty pressure queue and reports the excess', async () => {
  const transaction = vi.spyOn(db, 'transaction');
  expect(await pruneCompletedTraces({ ...retention(), usedBytes: async () => 200 })).toEqual({ removed: 0, overBudget: true });
  expect(transaction.mock.calls.length).toBeLessThanOrEqual(2);
});

test('caps work at eight transactions and 100 groups each', async () => {
  await runs(805, 1);
  expect(await listSessionTraces({ db, tags, sessionId })).toHaveLength(50);
  const transaction = vi.spyOn(db, 'transaction');
  const input = retention();
  expect(await pruneCompletedTraces(input)).toEqual({ removed: 800, overBudget: false });
  expect(transaction).toHaveBeenCalledTimes(8);
  expect(input.usedBytes).toHaveBeenCalledTimes(9);
  expect(await ids('runs')).toEqual(['0801', '0802', '0803', '0804', '0805']);
});

test('a queued writer on the same connection stays outside a failed maintenance transaction', async () => {
  const store = createSqliteTraceStore({ open: () => db, path: ':memory:', tags });
  const record = (errorId: string) => store.recordError({ errorId, operation: 'op', message: 'm', occurredAt: 1 });
  record('before');
  await store.flush({});
  await runs(1, 1);
  await db.exec({ sql: `INSERT INTO turns(app,scenario,"commit",trace_id,turn_id,ended_at)
    VALUES ('a','s','c','0001','turn',1)` });
  const run = db.run;
  db.run = async statement => {
    if (statement.sql.startsWith('DELETE FROM turns')) {
      record('during');
      await new Promise(resolve => setTimeout(resolve, 0));
      throw new Error('rollback');
    }
    return run(statement);
  };
  await expect(pruneCompletedTraces(retention())).rejects.toThrow('rollback');
  await store.flush({});
  expect(await db.query({ sql: 'SELECT error_id FROM errors ORDER BY error_id' })).toEqual([{ error_id: 'before' }, { error_id: 'during' }]);
  await store.close({});
});

test('timeline and memory queries wait for a same-connection retention rollback', async () => {
  await db.exec({ sql: groups });
  const by = { traceId: 'old' };
  const read = () => Promise.all([readTraceTimeline({ db, by }, tags), readTraceMemory({ db, by }, tags)]);
  const before = await read();
  const run = db.run;
  let during: ReturnType<typeof read> | undefined;
  db.run = async statement => {
    if (statement.sql.startsWith('DELETE FROM tool_calls')) {
      during = read();
      await new Promise(resolve => setTimeout(resolve, 0));
      throw new Error('rollback');
    }
    return run(statement);
  };
  await expect(pruneCompletedTraces(retention())).rejects.toThrow('rollback');
  await expect(during).resolves.toEqual(before);
});

test('joins conversation evidence by a stable alias and supports older session rows', async () => {
  const conversation = 'conversation-1';
  const prior = { ...tags, commit: 'prior' };
  for (const scope of [prior, tags]) {
    const store = createSqliteTraceStore({ tags: scope, path: ':memory:', open: () => db });
    store.recordAiTrace({ event: { kind: 'run_started', traceId: 'current', runId: 'run-1', at: 100,
      agentId: 'agent', provider: null, model: null, sessionId: conversation, input: null, tags: [] } });
    store.recordSpan({ traceId: 'trace-1', parentSpanId: null, spanId: 'span-1', kind: 'agent.run', name: 'invoke_agent', startedAt: 100,
      attributes: { 'gen_ai.conversation.id': conversation } });
    await store.flush({});
  }
  const [{ session_id: alias } = {}, second] = await db.query({ sql: 'SELECT session_id FROM runs' });
  expect(alias).toMatch(/^~[A-Za-z0-9_-]{43}$/);
  expect(second?.session_id).toBe(alias);
  const spans = await db.query({ sql: 'SELECT attributes FROM spans' });
  expect(spans.map(row => JSON.parse(String(row.attributes))['gen_ai.conversation.id'])).toEqual([alias, alias]);
  await db.run({ sql: 'INSERT INTO runs(app,scenario,"commit",trace_id,session_id) VALUES (?,?,?,?,?)',
    params: [tags.app, tags.scenario, tags.commit, 'legacy', conversation] });
  expect((await listSessionTraces({ db, tags, sessionId: conversation })).map(row => row.traceId)).toEqual(['current', 'legacy']);
  expect((await listSessionTraces({ db, tags, sessionId: String(alias) })).map(row => row.traceId)).toEqual(['current']);
});


test('looks up a formerly protected session when its original secret settings are available', async () => {
  const original = 'formerly-protected-session';
  const key = createHash('sha256').update(JSON.stringify([
    'jini.sqlite-trace.identifiers.v1', tags.app, tags.scenario, tags.commit, [original],
  ])).digest();
  const oldId = `~${createHmac('sha256', key).update(original).digest('base64url')}`;
  await db.run({ sql: 'INSERT INTO runs(app,scenario,"commit",trace_id,session_id) VALUES (?,?,?,?,?)',
    params: [tags.app, tags.scenario, tags.commit, 'legacy', oldId] });
  const input = { db, tags, sessionId: original };
  expect(await listSessionTraces(input)).toEqual([]);
  expect((await listSessionTraces(input, { exactSecrets: [original] })).map(row => row.traceId)).toEqual(['legacy']);
});

test('resumes deleting a large trace after a bounded transaction', async () => {
  await runs(1, 1);
  await db.exec({ sql: `WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i < 130)
    INSERT INTO turns(app,scenario,"commit",trace_id,turn_id,ended_at)
    SELECT 'a','s','c','0001',printf('%04d',i),1 FROM ids;
    INSERT INTO tool_calls(app,scenario,"commit",trace_id,turn_id,tool_call_id,name,started_at,ended_at)
    VALUES ('a','s','c','0001','turn','tool','work',0,1)` });
  const input = retention();
  const interrupted = await pruneCompletedTraces({ ...input, keepGoing: () => false });
  expect(interrupted.removed).toBe(0);
  expect(await ids('runs')).toEqual(['0001']);
  expect(await ids('turns')).toHaveLength(30);
  expect(await ids('tool_calls')).toHaveLength(1);
  await expect(pruneCompletedTraces(input)).resolves.toEqual({ removed: 1, overBudget: false });
  expect(await ids('turns')).toEqual([]);
  expect(await ids('tool_calls')).toEqual([]);
});

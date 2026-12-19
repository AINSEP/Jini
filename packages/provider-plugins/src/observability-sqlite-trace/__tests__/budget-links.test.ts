import { expect, it } from 'vitest';
import { createInMemoryEventLog, type EventLogBudgetReport } from '../../../../daemon/src/event-log.js';
import { createSqliteTraceObservabilityPort } from '../observability-port.js';
import { readTraceMemory } from '../reader.js';
import { createSqliteTraceStore } from '../store.js';
import { openTestTraceDatabase } from './trace-database.js';

const tags = { app: 'test', scenario: 'budget-links', commit: 'one' };
const other = { ...tags, commit: 'two' };

async function cutRun(onBudget: (report: EventLogBudgetReport) => void, global = false, runId = 'run') {
  const log = createInMemoryEventLog({}, {
    ...(global ? { maxTotalBytes: 1_000 } : { maxBytesPerRun: 1_000 }),
    terminalRetentionMs: null, onBudget,
  });
  await log.append({ runId, event: 'agent', data: {
    type: 'tool_result', toolUseId: 'shot', content: '{"content":[]}',
    media: [{ type: 'image', mimeType: 'image/png', data: 'A'.repeat(10_000) }],
  } });
  await log.append({ runId, event: 'end', data: { status: 'succeeded' } });
}

function fixture(db: ReturnType<typeof openTestTraceDatabase>['db'], scope = tags) {
  const store = createSqliteTraceStore({ tags: scope, open: () => db, path: ':memory:' });
  const port = createSqliteTraceObservabilityPort({ store });
  return {
    port,
    start(traceId: string, runId = 'run') {
      store.recordAiTrace({ event: { kind: 'run_started', traceId, runId, at: 1, agentId: 'agent',
        provider: null, model: null, sessionId: null, input: null, tags: [] } });
    },
    flush: () => store.flush({}),
  };
}

it('links an actual detached event-log cut only to its unique run in the same tag scope', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  const first = fixture(db);
  const second = fixture(db, other);
  first.start('target');
  first.start('unrelated', 'another-run');
  second.start('other-scope');
  await first.flush();
  await second.flush();
  await cutRun(report => first.port.recordBudget(report));
  await first.flush();

  const view = await readTraceMemory({ db, by: { runId: 'run' } }, tags);
  expect(view.budgets).toMatchObject([{ name: 'budget.event_log.run', kind: 'budget' }]);
  expect(JSON.parse(view.budgets[0]?.attributes as string)).toMatchObject({
    'budget.original_bytes': expect.any(Number), 'budget.kept_bytes': expect.any(Number),
  });
  expect((await readTraceMemory({ db, by: { traceId: 'unrelated' } })).budgets).toEqual([]);
  expect((await readTraceMemory({ db, by: { runId: 'run' } }, other)).budgets).toEqual([]);
  expect((await readTraceMemory({ db, by: { runId: 'run' } })).notice).toContain('multiple tag sets');
});

it('leaves an actual cut unassigned when its run has two owners in the same scope', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  const trace = fixture(db);
  trace.start('first');
  trace.start('second');
  await cutRun(report => trace.port.recordBudget(report));
  await trace.flush();

  expect(await db.query({ sql: `SELECT name, json_extract(attributes, '$."budget.run_id"') AS owner FROM spans WHERE kind = 'budget'` })).toEqual([{ name: 'budget.event_log.run', owner: 'run' }]);
  for (const traceId of ['first', 'second']) {
    expect((await readTraceMemory({ db, by: { traceId } })).budgets).toEqual([]);
  }
});

it('keeps an actual whole-log cut unassigned even inside an agent-run span', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  const trace = fixture(db);
  trace.start('target');
  const active = trace.port.trackAgentRun({ runId: 'run' });
  await active.run(() => cutRun(report => trace.port.recordBudget(report), true));
  active.end({ status: 'succeeded' });
  await trace.flush();

  expect(await db.query({ sql: "SELECT name, parent_span_id FROM spans WHERE kind = 'budget'" }))
    .toEqual([{ name: 'budget.event_log.total', parent_span_id: null }]);
  expect((await readTraceMemory({ db, by: { traceId: 'target' } })).budgets).toEqual([]);
});


it('links a valid explicit owner whose ID exceeds the generic attribute limit', async () => {
  using database = openTestTraceDatabase();
  const { db } = database;
  const trace = fixture(db);
  const runId = 'run-'.repeat(140);
  trace.start('target', runId);
  await cutRun(report => trace.port.recordBudget(report), false, runId);
  await trace.flush();

  const view = await readTraceMemory({ db, by: { runId } }, tags);
  expect(view.budgets).toMatchObject([{ name: 'budget.event_log.run' }]);
  expect(JSON.parse(String(view.budgets[0]?.attributes))['budget.run_id']).toBe(runId);
});

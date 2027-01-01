import { SQLITE_ROUTINE_REPORTED_MATCHES_SCHEMA } from '../sql/migrations/0005_jini_routine_reported_matches.js';
import { SQLITE_ROUTINE_AHEAD_SCHEMA } from '../sql/migrations/0004_jini_routine_ahead.js';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFeedWatchHandler } from '../feed-watch.js';
import { readFetchResponseText } from '@jini-ai/platform/fetch-with-timeout';
import { RoutineService } from '../scheduler.js';
import type { RoutineJobContext, RoutineJobHandler, RoutineDeliveryPort } from '../handlers.js';
import { createSqliteRoutineStore } from '../sql/routine-store.sqlite.js';
import { SQLITE_ROUTINES_SCHEMA } from '../sql/migrations/0001_jini_routines_v1.js';
import { SQLITE_ROUTINE_CREATOR_KIND_SCHEMA } from '../sql/migrations/0002_jini_routine_creator_kind.js';
import { SQLITE_ROUTINE_JOBS_SCHEMA } from '../sql/migrations/0003_jini_routine_jobs.js';
import { JINI_ROUTINES_LEDGER_TABLE, JINI_ROUTINES_MIGRATIONS } from '../sql/migrations/index.js';
import type { RoutineLimits, RoutineRunHandler, RoutineSpend } from '../types.js';

const boot = Date.UTC(2026, 11, 14, 8);
const at = boot + 60_000;
const cleanups: (() => void)[] = [];

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(boot); });
afterEach(() => {
  for (const clean of cleanups.splice(0).reverse()) clean();
  vi.useRealTimers();
});

function fixture() {
  const db = new Database(':memory:');
  cleanups.push(() => db.close());
  db.pragma('foreign_keys = ON');
  db.exec(SQLITE_ROUTINES_SCHEMA);
  db.exec(SQLITE_ROUTINE_CREATOR_KIND_SCHEMA);
  db.exec(SQLITE_ROUTINE_JOBS_SCHEMA);
  db.exec(SQLITE_ROUTINE_AHEAD_SCHEMA);
  db.exec(SQLITE_ROUTINE_REPORTED_MATCHES_SCHEMA);
  db.exec(`CREATE TABLE ${JINI_ROUTINES_LEDGER_TABLE} (id TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TEXT NOT NULL)`);
  for (const step of JINI_ROUTINES_MIGRATIONS) db.prepare(`INSERT INTO ${JINI_ROUTINES_LEDGER_TABLE} VALUES (?, ?, 'now')`).run(step.id, step.checksum);
  const { store, persistence } = createSqliteRoutineStore({ db, scope: 'test' });
  let generation = 0;
  return {
    store, persistence,
    create: (kind: string, limits?: RoutineLimits, spend?: RoutineSpend) => store.create({
      name: 'A job', prompt: '', target: { mode: 'create_each_run' },
      schedule: { kind: 'once', timezone: 'UTC', at }, job: { kind, input: {} }, ...(limits === undefined ? {} : { limits }), ...(spend === undefined ? {} : { spend }),
    }, { creatorId: 'owner', createdByKind: 'agent' }),
    start: async (handlers: RoutineJobHandler[], delivery?: RoutineDeliveryPort, options?: ConstructorParameters<typeof RoutineService>[1]) => {
      const service = new RoutineService({ store, persistence, handlers, delivery },
        { ...options, holderId: `owner-${++generation}`, log: vi.fn() });
      cleanups.push(() => service.stop({}));
      service.start();
      await service.whenReady();
      return service;
    },
  };
}

function handler(kind: string, start: RoutineJobHandler['start'], overrides: Partial<RoutineJobHandler> = {}): RoutineJobHandler {
  return { kind, start, inputSchema: { type: 'object' }, creationApproval: 'none', ...overrides };
}

const succeeded = () => ({ completion: Promise.resolve({ status: 'succeeded' as const }) });
const reminder = () => handler('reminder', () => ({
  completion: Promise.resolve({ status: 'succeeded', notify: { text: 'Send out content' } }),
}));

describe('generic routine runner', () => {
  it('records a missing handler while preserving the same slot for a host that restores it', async () => {
    const f = fixture();
    const job = await f.create('host-kind');
    const first = await f.start([]);
    await vi.advanceTimersByTimeAsync(at - boot);
    expect((await f.store.get({ id: job.id }))?.nextRunAt).toBe(at);
    expect((await f.store.listRuns({ routineId: job.id })).items).toEqual([
      expect.objectContaining({ status: 'failed', errorCode: 'ROUTINE_HANDLER_MISSING',
        error: 'ROUTINE_HANDLER_MISSING: no handler registered for job kind "host-kind"' }),
    ]);
    first.stop({});
    const start = vi.fn(succeeded);
    await f.start([handler('host-kind', start)]);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('hands the pre-approved actions to the scheduled run and not to a manual one', async () => {
    const f = fixture();
    const job = await f.create('host-kind');
    await f.store.update({ id: job.id, patch: { grants: { actions: [{ toolId: 'post', input: { channel: 'news' } }] } } });
    const contexts: RoutineJobContext[] = [];
    const service = await f.start([handler('host-kind', ctx => { contexts.push(ctx); return succeeded(); })]);
    await (await service.runNow({ routineId: job.id })).completion;
    await vi.advanceTimersByTimeAsync(at - boot);
    expect(contexts.map(ctx => [ctx.trigger, ctx.actionGate !== undefined])).toEqual([['manual', false], ['scheduled', true]]);
  });

  it.each([undefined, false])('forwards the persisted content setting (%s) and host policy to the scheduled run', async allowContentChanges => {
    const f = fixture();
    const job = await f.create('host-kind');
    const input = { channel: 'news', text: 'Draft' };
    const grants = {
      ...(allowContentChanges === undefined ? {} : { allowContentChanges }),
      actions: [{ toolId: 'post', input, varyingContent: { fields: ['text'], maxCallsPerRun: 1 } }],
    };
    await f.store.update({ id: job.id, patch: { grants } });
    const contexts: RoutineJobContext[] = [];
    await f.start([handler('host-kind', ctx => { contexts.push(ctx); return succeeded(); })], undefined, {
      routineToolContentPolicies: { post: { targetFields: ['channel'], contentFields: ['text'] } },
    });
    await vi.advanceTimersByTimeAsync(at - boot);
    expect(contexts).toHaveLength(1);
    const gate = contexts[0]!.actionGate!;
    expect(gate.claim({ executionId: 'first', toolId: 'post', input: { ...input, text: 'Updated' } })).toBe(allowContentChanges !== false);
    expect(gate.claim({ executionId: 'second', toolId: 'post', input })).toBe(allowContentChanges === false);
  });

  it('provides the same scheduled grants to a host running a legacy prompt routine', async () => {
    const f = fixture();
    await f.store.create({
      name: 'Digest', prompt: 'Send the digest', target: { mode: 'create_each_run' },
      schedule: { kind: 'once', timezone: 'UTC', at },
      grants: { actions: [{
        toolId: 'post', input: { channel: 'news', text: 'Draft' },
        varyingContent: { fields: ['text'], maxCallsPerRun: 1 },
      }] },
    }, { creatorId: 'owner' });
    const service = await f.start([], undefined, {
      routineToolContentPolicies: { post: { targetFields: ['channel'], contentFields: ['text'] } },
    });
    const handler = vi.fn<RoutineRunHandler>(async ({ runId }) => ({
      runId, projectId: 'project', conversationId: 'conversation', agentRunId: 'agent-run', ...succeeded(),
    }));
    service.setRunHandler({ handler });
    await vi.advanceTimersByTimeAsync(at - boot);
    expect(handler).toHaveBeenCalledOnce();
    const { actionGate, spendGate } = handler.mock.calls[0]![0];
    expect(actionGate?.claim({ executionId: 'one', toolId: 'post', input: { channel: 'news', text: 'Published digest' } })).toBe(true);
    await expect(spendGate?.request({ toolId: 'pay', summary: 'Order' })).resolves.toMatchObject({
      decision: 'declined', code: 'ROUTINE_SPEND_CAP_REQUIRED',
    });
  });

  it('delivers once across restart and disables a scheduled reminder', async () => {
    const f = fixture();
    const job = await f.create('reminder');
    const deliver = vi.fn(() => ({ ref: 'notice' }));
    const service = await f.start([reminder()], { deliver });
    await vi.advanceTimersByTimeAsync(at - boot);
    expect(deliver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'Send out content' }));
    service.stop({});
    await f.start([reminder()], { deliver });
    expect(deliver).toHaveBeenCalledTimes(1);
    expect((await f.store.get({ id: job.id }))?.enabled).toBe(false);
    expect((await f.store.getLatestRun({ routineId: job.id }))?.refs).toEqual({ delivery: 'notice' });
  });

  it('uses the same delivery key after a process loses an in-flight acknowledgement', async () => {
    const f = fixture();
    const job = await f.create('reminder');
    const receipts = new Map<string, string>();
    const deliver = vi.fn(({ run }: Parameters<RoutineDeliveryPort['deliver']>[0]) => {
      const existing = receipts.get(run.id);
      if (existing) return Promise.resolve({ ref: existing });
      receipts.set(run.id, 'delivered');
      return new Promise<never>(() => {});
    });
    const first = await f.start([reminder()], { deliver });
    await vi.advanceTimersByTimeAsync(at - boot);
    first.stop({});
    await f.start([reminder()], { deliver });
    expect(deliver).toHaveBeenCalledTimes(2);
    expect(receipts.size).toBe(1);
    expect(await f.store.getLatestRun({ routineId: job.id })).toMatchObject({ status: 'succeeded', refs: { delivery: 'delivered' } });
  });

  it('retries only delivery, survives a restart during backoff, and disables after exhaustion', async () => {
    const f = fixture();
    const job = await f.create('reminder');
    const kind = reminder();
    const start = vi.fn(kind.start);
    const deliver = vi.fn((_input: Parameters<RoutineDeliveryPort['deliver']>[0]) => { throw new Error('offline'); });
    const service = await f.start([{ ...kind, start }], { deliver });
    await vi.advanceTimersByTimeAsync(at - boot);
    expect((await f.store.get({ id: job.id }))?.enabled).toBe(true);
    expect(deliver).toHaveBeenCalledTimes(1);
    service.stop({});
    await f.start([{ ...kind, start }], { deliver });
    await vi.advanceTimersByTimeAsync(36_000);
    expect(start).toHaveBeenCalledTimes(1);
    expect(deliver).toHaveBeenCalledTimes(4);
    expect(new Set(deliver.mock.calls.map(([input]) => input.run.id)).size).toBe(1);
    expect(await f.store.getLatestRun({ routineId: job.id })).toMatchObject({ status: 'failed', errorCode: 'ROUTINE_DELIVERY_FAILED' });
    expect((await f.store.get({ id: job.id }))?.enabled).toBe(false);
  });

  it('prepares before the slot, starts on the slot and times the job from start', async () => {
    const f = fixture();
    await f.create('host-kind', { timeMs: 500 });
    const prepare = vi.fn();
    const start = vi.fn(() => ({ completion: new Promise<never>(() => {}) }));
    await f.start([handler('host-kind', start, { leadMs: 10_000, prepare })]);
    await vi.advanceTimersByTimeAsync(at - boot - 10_000);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(start).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('enforces the default model cap with the exact outcome and abort signal', async () => {
    const f = fixture();
    const routine = await f.create('agent-run');
    let signal!: AbortSignal;
    await f.start([handler('agent-run', ctx => {
      signal = ctx.signal;
      ctx.record({ costMicros: 1_000_000 });
      return succeeded();
    })]);
    await vi.advanceTimersByTimeAsync(at - boot);
    expect(signal.aborted).toBe(true);
    expect(await f.store.getLatestRun({ routineId: routine.id })).toMatchObject({
      status: 'limited', costMicros: 1_000_000, errorCode: 'ROUTINE_LIMIT_REACHED',
      error: "ROUTINE_LIMIT_REACHED: run stopped at $1.00 of $1.00 (cost cap for this job); raise the cap in the schedule's settings to let it finish",
    });
  });

  it('lets a raised cost cap run past one dollar', async () => {
    const f = fixture();
    const routine = await f.create('agent-run', { costMicros: 5_000_000 });
    await f.start([handler('agent-run', ctx => {
      ctx.record({ costMicros: 2_000_000 });
      return succeeded();
    })]);
    await vi.advanceTimersByTimeAsync(at - boot);
    expect(await f.store.getLatestRun({ routineId: routine.id })).toMatchObject({ status: 'succeeded', costMicros: 2_000_000 });
  });

  it('times out a run with no reported usage and records the engine in history', async () => {
    const f = fixture();
    const routine = await f.create('agent-run');
    await f.start([handler('agent-run', () => ({ completion: new Promise<never>(() => {}) }), {
      capabilities: () => ({ tools: false, engine: 'example' }),
    })]);
    await vi.advanceTimersByTimeAsync(at - boot + 900_000);
    const run = await f.store.getLatestRun({ routineId: routine.id });
    expect(run).toMatchObject({ status: 'limited', errorCode: 'ROUTINE_LIMIT_REACHED' });
    expect(await f.store.listRunEntries?.({ runId: run!.id })).toEqual([
      expect.objectContaining({ text: 'cost not reported by engine example' }),
    ]);
  });

  it('records a payment cap independently of model cost and lets the handler finish', async () => {
    const f = fixture();
    const routine = await f.create('agent-run', undefined, { autoPay: true, capMicros: 1_000_000, currency: 'USD', per: 'run' });
    const start = (ctx: RoutineJobContext) => ({
      completion: (async () => {
        ctx.record({ costMicros: 100_000 });
        const blocked = await ctx.spendGate.request({
          toolId: 'pay', summary: 'Purchase', quote: {
            quoteId: 'payment-1', maxChargeMicros: 2_000_000, currency: 'USD', expiresAt: at + 60_000,
          },
        });
        expect(blocked).toMatchObject({ decision: 'cap-reached', code: 'ROUTINE_SPEND_CAP_REACHED' });
        expect(ctx.signal.aborted).toBe(false);
        return { status: 'succeeded' as const, summary: 'Finished after payment was blocked' };
      })(),
    });
    await f.start([handler('agent-run', start)]);
    await vi.advanceTimersByTimeAsync(at - boot);
    expect(await f.store.getLatestRun({ routineId: routine.id })).toMatchObject({
      status: 'limited', costMicros: 100_000, errorCode: 'ROUTINE_SPEND_CAP_REACHED', summary: 'Finished after payment was blocked',
    });
  });

  it('counts time spent waiting for a payment approval against the run limit', async () => {
    const f = fixture();
    const routine = await f.create('host-kind', { timeMs: 500 });
    const approve = vi.fn(({ signal }: { signal: AbortSignal }) => new Promise<boolean>(resolve => {
      signal.addEventListener('abort', () => resolve(false), { once: true });
    }));
    await f.start([handler('host-kind', ctx => ({
      completion: ctx.spendGate.request({ toolId: 'pay', summary: 'Purchase' }, { approve })
        .then(() => ({ status: 'succeeded' as const })),
    }))]);
    await vi.advanceTimersByTimeAsync(at - boot);
    expect(approve).toHaveBeenCalledTimes(1);
    expect(await f.store.getLatestRun({ routineId: routine.id })).toMatchObject({ status: 'running' });
    await vi.advanceTimersByTimeAsync(500);
    const run = await f.store.getLatestRun({ routineId: routine.id });
    expect(run).toMatchObject({ status: 'limited', errorCode: 'ROUTINE_LIMIT_REACHED', error: expect.stringContaining('waited for approval') });
    expect(await f.store.listRunEntries?.({ runId: run!.id })).toContainEqual(
      expect.objectContaining({ text: 'Waiting for your approval to make a payment' }),
    );
  });

  it('keeps a due job pending while its kind is full and can cancel the active job', async () => {
    const f = fixture();
    const first = await f.create('host-kind');
    const second = await f.create('host-kind');
    let signal!: AbortSignal;
    const start = vi.fn((ctx: RoutineJobContext) => {
      signal = ctx.signal;
      return { completion: new Promise<never>(() => {}) };
    });
    const service = await f.start([handler('host-kind', start)], undefined, { maxConcurrentRunsByKind: { 'host-kind': 1 }, maxArmMs: 120_000 });
    const active = await service.runNow({ routineId: first.id });
    await vi.advanceTimersByTimeAsync(at - boot);
    expect(start).toHaveBeenCalledTimes(1);
    expect((await f.store.get({ id: second.id }))?.nextRunAt).toBe(at);
    const run = await f.store.getLatestRun({ routineId: first.id });
    expect(service.cancelRun({ routineId: first.id, runId: run!.id })).toBe(true);
    await active.completion;
    expect(signal.aborted).toBe(true);
    expect(await f.store.getLatestRun({ routineId: first.id })).toMatchObject({ status: 'canceled' });
  });
});

it('hands the lease to a newer build before a due slot without duplicate delivery', async () => {
  const f = fixture();
  const routine = await f.create('reminder');
  const deliver = vi.fn(() => ({ ref: 'notice' }));
  const clock = { leaseTtlMs: 3_000, monotonicNow: Date.now };
  const old = await f.start([reminder()], { deliver }, { ...clock, holderVersion: 1 });
  const upgraded = new RoutineService({ store: f.store, persistence: f.persistence, handlers: [reminder()], delivery: { deliver } },
    { ...clock, holderId: 'upgraded', holderVersion: 2, log: vi.fn() });
  cleanups.push(() => upgraded.stop({}));
  upgraded.start();
  expect(old.leaseState()).toBe('owner');
  expect(upgraded.leaseState()).toBe('passive');
  await vi.advanceTimersByTimeAsync(at - boot);
  await upgraded.whenReady();
  expect(old.leaseState()).toBe('stopped');
  expect(upgraded.leaseState()).toBe('owner');
  expect(deliver).toHaveBeenCalledTimes(1);
  expect((await f.store.listRuns({ routineId: routine.id })).items).toHaveLength(1);
});

it('notifies only for new match keys across scheduler restarts and keeps failure notices', async () => {
  const f = fixture();
  const job = await f.create('match');
  await f.store.update({ id: job.id, patch: {
    schedule: { kind: 'hourly', minute: 1 },
    delivery: { channels: ['desktop'], severity: 'normal', notify: 'new-match' },
  } });
  const a = { key: 'a', title: 'First result' };
  const b = { key: 'b', title: 'Second result' };
  const outcomes: import('../handlers.js').RoutineJobOutcome[] = [
    { status: 'succeeded', matches: [a, a] },
    { status: 'succeeded', matches: [a] },
    { status: 'failed', matches: [b], notify: { text: 'Run failed' } },
    { status: 'succeeded', matches: [b, a] },
  ];
  const deliver = vi.fn<RoutineDeliveryPort['deliver']>(() => ({ ref: 'notice' }));
  const handlers = [handler('match', () => ({ completion: Promise.resolve(outcomes.shift()!) }))];
  const first = await f.start(handlers, { deliver });
  await vi.advanceTimersByTimeAsync(at - boot);
  expect(deliver.mock.calls.map(([notice]) => notice.items)).toEqual([[{ title: 'First result' }]]);
  first.stop({});
  await f.start(handlers, { deliver });
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(await f.store.getLatestRun({ routineId: job.id })).toMatchObject({ status: 'succeeded' });
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(deliver.mock.calls[1]?.[0].text).toBe('Run failed');
  expect(f.persistence.readReportedMatches?.({ routineId: job.id })).toEqual(['a']);
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(deliver.mock.calls[2]?.[0].items).toEqual([{ title: 'Second result' }]);
  expect(f.persistence.readReportedMatches?.({ routineId: job.id })).toEqual(['a', 'b']);
});

it('delivers only the new feed entries after reopening the routine service', async () => {
  const f = fixture();
  const job = await f.store.create({
    name: 'Feed', prompt: '', target: { mode: 'create_each_run' },
    schedule: { kind: 'hourly', minute: 1 },
    job: { kind: 'feed-watch', input: { url: 'https://example.org/feed' } },
    delivery: { channels: ['desktop'], severity: 'normal', notify: 'new-match' },
  }, { creatorId: 'owner' });
  const a = { id: 'a', title: 'First entry' };
  const b = { id: 'b', title: 'Second entry' };
  const response = (items: typeof a[]) => Response.json({ version: 'https://jsonfeed.org/version/1.1', items });
  const fetch = vi.fn<() => Promise<Response>>()
    .mockResolvedValueOnce(response([a]))
    .mockResolvedValueOnce(response([b, a]));
  const deliver = vi.fn<RoutineDeliveryPort['deliver']>(() => ({ ref: 'notice' }));
  const handlers = [createFeedWatchHandler({ fetch, readText: readFetchResponseText })];

  const first = await f.start(handlers, { deliver });
  await vi.advanceTimersByTimeAsync(at - boot);
  expect(deliver.mock.calls.map(([notice]) => notice.items)).toEqual([[{ title: 'First entry' }]]);
  first.stop({});

  await f.start(handlers, { deliver });
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(deliver.mock.calls.map(([notice]) => notice.items)).toEqual([
    [{ title: 'First entry' }], [{ title: 'Second entry' }],
  ]);
  expect(await f.store.getLatestRun({ routineId: job.id })).toMatchObject({ status: 'succeeded' });
});

it.each(['user', 'shutdown', 'limit', 'lease_lost'] as const)('keeps the stop source %s on the signal and completion', async source => {
  const f = fixture();
  const routine = await f.create('host-kind', { timeMs: source === 'limit' ? 1000 : 10000 });
  let signal!: AbortSignal;
  const service = await f.start([handler('host-kind', ctx => {
    signal = ctx.signal;
    return { completion: new Promise<never>(() => {}) };
  })], undefined, { leaseTtlMs: 3000, monotonicNow: Date.now });
  const active = await service.runNow({ routineId: routine.id });
  if (source === 'user') service.cancelRun({ routineId: routine.id, runId: active.runId! });
  if (source === 'shutdown') service.stop({});
  if (source === 'lease_lost') {
    vi.spyOn(f.persistence, 'acquireLease').mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(1100);
  }
  if (source === 'limit') await vi.advanceTimersByTimeAsync(1000);
  expect(await active.completion).toMatchObject({ cancelSource: source });
  expect(signal.reason).toMatchObject({ cancelSource: source });
});

it('leaves a successor result intact on late lease loss', async () => {
  const f = fixture();
  const routine = await f.create('host-kind');
  const service = await f.start([handler('host-kind', () => ({ completion: new Promise<never>(() => {}) }))],
    undefined, { leaseTtlMs: 3000, monotonicNow: Date.now });
  const active = await service.runNow({ routineId: routine.id });
  f.persistence.updateRun({ id: active.runId!, patch: { status: 'interrupted', summary: 'successor' } });
  vi.spyOn(f.persistence, 'acquireLease').mockReturnValue(false);
  await vi.advanceTimersByTimeAsync(1100);
  await active.completion;
  expect(await f.store.getLatestRun({ routineId: routine.id })).toMatchObject({ status: 'interrupted', summary: 'successor' });
});

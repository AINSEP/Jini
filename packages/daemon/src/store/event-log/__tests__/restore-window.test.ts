import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { createRunLifecycle } from '../../../run-lifecycle.js';
import { createKernelSqliteEventLog, createSqliteEventLog, type SqliteEventLogDatabase, type SqliteEventLogOptions } from '../sql/sqlite.js';

type LogInput = { db: Database.Database; clock: { nowMs(): number } };

const factories = {
  sync: async ({ db, clock }: LogInput, options: SqliteEventLogOptions = {}) => createSqliteEventLog({ db, clock }, options),
  kernel: ({ db, clock }: LogInput, options: SqliteEventLogOptions = {}) =>
    createKernelSqliteEventLog({ kernel: sqliteKernel<SqliteEventLogDatabase>({ source: db }), clock }, options),
};

const HOUR = 3_600_000;
const FINISHED = { status: 'succeeded', resumable: false };

// Both adapters must pick the same runs, or a host's restart would depend on which one it opened.
describe.each(Object.entries(factories))('%s event log — runs to restore at boot', (_name, open) => {
  it('closes a resumed attempt interrupted after a previous end exactly once', async () => {
    const db = new Database(':memory:');
    try {
      const eventLog = await open({ db, clock: { nowMs: Date.now } });
      const first = createRunLifecycle({ eventLog });
      const { run: { id: runId } } = await first.start({ contextRef: 'recovery' });
      await first.finish({ runId, status: 'failed', code: 1, signal: null, resumable: true });
      expect(await first.resume({ runId })).toMatchObject({ resumed: true });
      await first.emit({ runId, input: { event: 'agent', data: { type: 'text_delta', delta: 'continued' } } });

      await createRunLifecycle({ eventLog }).rehydrate({});
      const next = createRunLifecycle({ eventLog });
      await next.rehydrate({});
      const replay = await eventLog.replay({ runId, afterCursor: null });
      if (replay.kind !== 'ok') throw new Error('Missing run');
      expect(replay.entries.map(entry => entry.event)).toEqual(['start', 'end', 'agent', 'end']);
      expect(replay.entries.at(-1)?.data).toMatchObject({ failure: { code: 'RUN_INTERRUPTED' }, resumable: true });
      expect(await next.resume({ runId })).toMatchObject({ resumed: true });
    } finally { db.close(); }
  });

  it('leaves out only runs whose newest event is an end older than the limit', async () => {
    const db = new Database(':memory:');
    let now = 0;
    try {
      const log = await open({ db, clock: { nowMs: () => now } });
      const append = async (runId: string, event: string, at: number) => {
        now = at;
        await log.append({ runId, event, data: event === 'end' ? FINISHED : {} });
      };
      await append('ended-before', 'start', 1);
      await append('ended-before', 'end', 99);
      await append('ended-at-limit', 'end', 100);
      await append('ended-after', 'end', 101);
      await append('never-ended', 'start', 1);
      // Resumed after its end: the newest event says it was still going.
      await append('resumed', 'end', 2);
      await append('resumed', 'agent', 3);
      expect(await log.listRunIdsToRestore!({ endedBefore: 100 }))
        .toEqual(['ended-after', 'ended-at-limit', 'never-ended', 'resumed']);
      expect(await log.listRunIdsToRestore!({ endedBefore: -Infinity })).toEqual(await log.listRunIds({}));
    } finally { db.close(); }
  });

  it('finds the newest event after older ones were evicted, and lists a run it holds no event for', async () => {
    const db = new Database(':memory:');
    try {
      const clock = { nowMs: () => 1 };
      const capped = await open({ db, clock }, { maxEntriesPerRun: 1 });
      for (const event of ['start', 'agent', 'end']) await capped.append({ runId: 'evicted', event, data: FINISHED });
      const empty = await open({ db, clock }, { maxEntriesPerRun: 0 });
      await empty.append({ runId: 'no-events', event: 'end', data: FINISHED });
      expect(await empty.listRunIdsToRestore!({ endedBefore: 100 })).toEqual(['no-events']);
    } finally { db.close(); }
  });

  it('a restart reads back recent and unfinished runs only, and deletes nothing', async () => {
    const db = new Database(':memory:');
    let now = 0;
    try {
      const log = await open({ db, clock: { nowMs: () => now } });
      const boot = Date.now();
      now = boot - 30 * HOUR;
      for (const runId of ['old-1', 'old-2', 'old-3', 'interrupted']) await log.append({ runId, event: 'start', data: { contextRef: 'ctx' } });
      for (const runId of ['old-1', 'old-2', 'old-3']) await log.append({ runId, event: 'end', data: FINISHED });
      now = boot - HOUR;
      await log.append({ runId: 'recent', event: 'start', data: { contextRef: 'ctx' } });
      await log.append({ runId: 'recent', event: 'end', data: FINISHED });

      const replay = vi.spyOn(log, 'replay');
      const lifecycle = createRunLifecycle({ eventLog: log }, { slowRunThresholdMs: null });
      await lifecycle.rehydrate({});

      expect(replay.mock.calls.map(([input]) => input.runId)).toEqual(['interrupted', 'recent']);
      expect(await lifecycle.get({ runId: 'recent' })).toMatchObject({ state: 'succeeded' });
      expect(await lifecycle.get({ runId: 'interrupted' })).toMatchObject({ state: 'failed' });
      expect(await log.listRunIds({})).toEqual(['interrupted', 'old-1', 'old-2', 'old-3', 'recent']);
      expect(await log.replay({ runId: 'old-1', afterCursor: null })).toMatchObject({ kind: 'ok', entries: [{ event: 'start' }, { event: 'end' }] });
    } finally { db.close(); }
  });

  it('still reads and removes old runs when the host drops events on eviction', async () => {
    const db = new Database(':memory:');
    let now = Date.now() - 30 * HOUR;
    try {
      const log = await open({ db, clock: { nowMs: () => now } });
      await log.append({ runId: 'old', event: 'start', data: { contextRef: 'ctx' } });
      await log.append({ runId: 'old', event: 'end', data: FINISHED });
      now = Date.now();
      const lifecycle = createRunLifecycle({ eventLog: log }, { slowRunThresholdMs: null, dropEventsOnEviction: true });
      await lifecycle.rehydrate({});
      await vi.waitFor(async () => expect(await log.listRunIds({})).toEqual([]));
    } finally { db.close(); }
  });
});

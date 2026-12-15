import Database from 'better-sqlite3';
import { afterEach, expect, it, vi } from 'vitest';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { runMigrations } from '@jini-ai/db/migrate';
import { RoutineService } from '../scheduler.js';
import { createSqliteRoutineStore, migrateJiniRoutines } from '../sql/routine-store.sqlite.js';
import type { RoutineCreateInput } from '../routine-store.js';

const hour = 3_600_000;
const day = 24 * hour;
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.useRealTimers();
});

/** The real SQLite store and a durable service over it; `sleep` moves the clock while the host is down. */
async function host({ withStore = true }: { withStore?: boolean } = {}) {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 10, 24, 12, 10));
  const db = new Database(':memory:');
  const kernel = sqliteKernel<unknown>({ source: db });
  await migrateJiniRoutines({ kernel, runMigrations });
  let id = 0;
  const { store, persistence } = createSqliteRoutineStore({ db, scope: 'workspace' }, { now: Date.now, newId: () => `id-${++id}` });
  const handler = vi.fn(async () => ({ projectId: 'p', conversationId: 'c', agentRunId: 'a',
    completion: Promise.resolve({ status: 'succeeded' as const }) }));
  const log = vi.fn();
  let service: RoutineService | undefined;
  const start = async () => {
    service = new RoutineService({ persistence, ...(withStore ? { store } : {}) },
      { holderId: 'host', now: Date.now, newId: () => `run-${++id}`, maxArmMs: hour, log });
    service.setRunHandler({ handler });
    service.start({});
    await service.whenReady({});
    await vi.advanceTimersByTimeAsync(0);
  };
  cleanups.push(async () => { service?.stop({}); await kernel.close(); if (db.open) db.close(); });
  const create = (input: Partial<RoutineCreateInput>) => store.create({ name: 'Brief', prompt: 'Brief',
    schedule: { kind: 'hourly', minute: 0 }, target: { mode: 'create_each_run' }, ...input }, { creatorId: 'owner' });
  const stop = () => service?.stop({});
  return { store, handler, log, start, stop, create };
}

it('a 5-day sleep on an hourly skip routine writes one skipped run with missedCount=120 and runs no agent', async () => {
  const h = await host();
  const routine = await h.create({ missedRun: 'skip' });
  const firstSlot = Date.UTC(2026, 10, 24, 13);
  expect(routine.nextRunAt).toBe(firstSlot);
  // Down from just before the first slot until 30 minutes past the 120th.
  vi.setSystemTime(firstSlot + 119 * hour + 30 * 60_000);
  await h.start();
  expect(h.handler).not.toHaveBeenCalled();
  const runs = (await h.store.listRuns({ routineId: routine.id })).items;
  expect(runs).toEqual([expect.objectContaining({ trigger: 'scheduled', status: 'skipped', missedCount: 120,
    slotAt: firstSlot, lastSlotAt: firstSlot + 119 * hour, catchUp: false, startedAt: Date.now(), completedAt: Date.now(),
    summary: 'Skipped 120 missed runs: this routine is set to skip runs it missed.' })]);
  expect(await h.store.get({ id: routine.id })).toMatchObject({ enabled: true, nextRunAt: firstSlot + 120 * hour });
  // A second reconcile finds the next slot in the future and writes nothing more.
  h.stop();
  await h.start();
  expect((await h.store.listRuns({ routineId: routine.id })).items).toHaveLength(1);
  // The next slot runs as usual.
  await vi.advanceTimersByTimeAsync(30 * 60_000);
  expect(h.handler).toHaveBeenCalledTimes(1);
  expect((await h.store.listRuns({ routineId: routine.id })).items.map((run) => run.status)).toEqual(['succeeded', 'skipped']);
});

it('the same sleep on a catch-up-one routine runs one late run instead', async () => {
  const h = await host();
  const routine = await h.create({});
  expect(routine.missedRun).toBe('catch-up-one');
  vi.setSystemTime(Date.UTC(2026, 10, 24, 13) + 119 * hour + 30 * 60_000);
  await h.start();
  expect(h.handler).toHaveBeenCalledTimes(1);
  expect((await h.store.listRuns({ routineId: routine.id })).items).toEqual([
    expect.objectContaining({ status: 'succeeded', catchUp: true })]);
});

it('a missed once routine set to skip records one skipped run and turns off', async () => {
  const h = await host();
  const at = Date.UTC(2026, 10, 25, 9);
  const routine = await h.create({ missedRun: 'skip', schedule: { kind: 'once', at, timezone: 'Europe/London' } });
  vi.setSystemTime(at + day);
  await h.start();
  expect(h.handler).not.toHaveBeenCalled();
  expect((await h.store.listRuns({ routineId: routine.id })).items).toEqual([expect.objectContaining({ status: 'skipped',
    missedCount: 1, slotAt: at, lastSlotAt: at, summary: 'Skipped 1 missed run: this routine is set to skip runs it missed.' })]);
  expect(await h.store.get({ id: routine.id })).toMatchObject({ enabled: false, nextRunAt: null, revision: Number(routine.revision) + 1 });
});

it('a skip routine still runs an on-time slot', async () => {
  const h = await host();
  const routine = await h.create({ missedRun: 'skip' });
  await h.start();
  await vi.advanceTimersByTimeAsync(routine.nextRunAt! - Date.now());
  expect(h.handler).toHaveBeenCalledTimes(1);
  expect((await h.store.listRuns({ routineId: routine.id })).items).toEqual([expect.objectContaining({ status: 'succeeded', catchUp: false })]);
});

it('warns once, naming the fix, when once routines are scheduled without store', async () => {
  const h = await host({ withStore: false });
  await h.create({ schedule: { kind: 'once', at: Date.UTC(2026, 10, 25, 9), timezone: 'UTC' } });
  await h.create({ schedule: { kind: 'once', at: Date.UTC(2026, 10, 26, 9), timezone: 'UTC' } });
  await h.create({});
  await h.start();
  const warnings = h.log.mock.calls.filter(([code]) => code === 'ROUTINES_ONCE_WITHOUT_STORE');
  expect(warnings).toEqual([['ROUTINES_ONCE_WITHOUT_STORE', expect.stringContaining('Fix: pass the routine store')]]);
  expect(warnings[0]?.[1]).toContain('created without `store`');
});

it.each([
  ['with store, once routines', true, { kind: 'once', at: Date.UTC(2026, 10, 25, 9), timezone: 'UTC' }],
  ['without store, no once routine', false, { kind: 'hourly', minute: 0 }],
] as const)('does not warn %s', async (_case, withStore, schedule) => {
  const h = await host({ withStore });
  await h.create({ schedule });
  await h.start();
  expect(h.log.mock.calls.filter(([code]) => code === 'ROUTINES_ONCE_WITHOUT_STORE')).toEqual([]);
});

/**
 * Once and cron routines on the durable path (design §4.1 step 6). A once routine's claim stores
 * `nextRunAt = null` because its instant has passed, so it cannot fire twice; after a successful
 * run the scheduler also turns it off through the store's update path, with the revision check.
 * The persistence fake follows `scheduler.durable.test.ts`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClientFacingError } from '@jini-ai/core/contracts/server';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { RoutineService } from '../scheduler.js';
import type { RoutineStore } from '../routine-store.js';
import type {
  DurableRoutine, RoutineDurablePersistence, RoutineRun, RoutineRunCompletion, RoutineRunHandler, RoutineRunHandlerStart, RoutineSchedule,
} from '../types.js';

const minute = 60_000;
const hour = 60 * minute;
const boot = Date.parse('2026-12-14T09:00:00.000Z');
const at = boot + 2 * hour;

function fixture({ schedule, nextRunAt, withStore = true }: { schedule: RoutineSchedule; nextRunAt: number | null; withStore?: boolean }) {
  vi.useFakeTimers();
  vi.setSystemTime(boot);
  const routine: DurableRoutine = { id: 'r', name: 'Reminder', prompt: 'Remind me', schedule,
    target: { mode: 'create_each_run' }, skillId: null, agentId: null, context: {}, enabled: true,
    nextRunAt, lastRun: null, createdAt: 1, updatedAt: 1, revision: 1, creatorId: 'owner', createdByKind: 'person', model: null };
  const runs: RoutineRun[] = [];
  let holder = '';
  let expiry = 0;
  const persistence: RoutineDurablePersistence = {
    list: () => [{ ...routine }],
    insertRun: ({ run }, options = {}) => {
      if (holder !== options.holderId || expiry <= Date.now()) return false;
      if (runs.some((r) => r.routineId === run.routineId && r.status === 'running')) return false;
      runs.push({ ...run }); return true;
    },
    updateRun: ({ id, patch }) => { const row = runs.find((r) => r.id === id); if (row) Object.assign(row, patch); },
    getLatestRun: () => runs.at(-1) ?? null,
    claimDueSlot: vi.fn<RoutineDurablePersistence['claimDueSlot']>(({ expectedNextRunAt, nextRunAt: next, run, holderId, now }) => {
      if (holder !== holderId || expiry <= now) return { claimed: false, reason: 'lease-lost' };
      if (!routine.enabled) return { claimed: false, reason: 'disabled' };
      if (routine.nextRunAt !== expectedNextRunAt) return { claimed: false, reason: 'slot-moved' };
      routine.nextRunAt = next;
      if (runs.some((r) => r.status === 'running')) return { claimed: false, reason: 'active-run' };
      runs.push({ ...run }); return { claimed: true };
    }),
    setNextRunAt: ({ expected, nextRunAt: next, holderId, now }) => {
      if (holder !== holderId || expiry <= now || routine.nextRunAt !== expected) return false;
      routine.nextRunAt = next; return true;
    },
    recordSkipped: vi.fn<RoutineDurablePersistence['recordSkipped']>(({ expected, nextRunAt: next, run, holderId, now }) => {
      if (holder !== holderId || expiry <= now || !routine.enabled || routine.nextRunAt !== expected) return false;
      routine.nextRunAt = next;
      if (next === null) { routine.enabled = false; routine.revision += 1; }
      runs.push({ ...run }); return true;
    }),
    listInFlight: ({ excludeHolderId } = {}) => runs.filter((r) => r.status === 'running' && r.holderId !== excludeHolderId),
    markInterrupted: ({ runIds }) => { for (const r of runs) if (runIds.includes(r.id)) r.status = 'interrupted'; },
    acquireLease: ({ holderId, now, ttlMs }) => {
      if (holder && holder !== holderId && expiry > now) return false;
      holder = holderId; expiry = now + ttlMs; return true;
    },
    releaseLease: ({ holderId }) => { if (holder === holderId) { holder = ''; expiry = 0; } },
  };
  // The store's update path, with the same revision check as the SQLite store.
  const setEnabled = vi.fn<RoutineStore['setEnabled']>(async ({ id, enabled }, { expectedRevision } = {}) => {
    if (id !== routine.id) return null;
    if (expectedRevision !== undefined && routine.revision !== expectedRevision) {
      throw new ClientFacingError({ apiError: { code: 'CONFLICT', message: 'Routine changed', details: { reason: 'ROUTINE_CHANGED' } } });
    }
    routine.enabled = enabled;
    routine.revision += 1;
    if (!enabled) routine.nextRunAt = null;
    return { ...routine };
  });
  const store = { setEnabled };
  const completions: Array<(completion: RoutineRunCompletion) => void> = [];
  const handler = vi.fn(async (_input: Parameters<RoutineRunHandler>[0]): Promise<RoutineRunHandlerStart> => ({
    projectId: '', conversationId: 'c', agentRunId: '', assistantMessageId: 'm',
    completion: new Promise<RoutineRunCompletion>((resolve) => { completions.push(resolve); }),
    prepare: vi.fn(), start: vi.fn(), discardUnstarted: vi.fn(),
  }));
  const log = vi.fn();
  const record = vi.fn<ErrorReporter['record']>(() => ({ errorId: 'ERR-AAAA-BBBB-CCCC-0001' }));
  let id = 0;
  const makeService = (holderId: string) => {
    const service = new RoutineService({ persistence, ...(withStore ? { store } : {}) },
      { holderId, now: Date.now, newId: () => String(++id), log, reporter: { record } });
    service.setRunHandler({ handler });
    return service;
  };
  return { routine, runs, persistence, setEnabled, handler, completions, log, record, makeService };
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const onceSchedule: RoutineSchedule = { kind: 'once', at, timezone: 'Europe/London' };

describe('once routines on the durable path', () => {
  it('fires exactly once at its instant, then never again', async () => {
    const f = fixture({ schedule: onceSchedule, nextRunAt: at });
    const service = f.makeService('a');
    service.start({});
    try {
      await service.whenReady({}, {});
      await vi.advanceTimersByTimeAsync(2 * hour - 1);
      expect(f.handler).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(f.handler).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ trigger: 'scheduled', slotAt: at, catchUp: false }));
      expect(f.routine.nextRunAt).toBeNull();
      await vi.advanceTimersByTimeAsync(3 * 24 * hour);
      expect(f.handler).toHaveBeenCalledTimes(1);
      expect(f.runs).toHaveLength(1);
    } finally {
      service.stop({});
    }
  });

  it('still fires once when the service restarts before its instant', async () => {
    const f = fixture({ schedule: onceSchedule, nextRunAt: at });
    const first = f.makeService('a');
    first.start({});
    await first.whenReady({}, {});
    await vi.advanceTimersByTimeAsync(hour);
    first.stop({});
    expect(f.handler).not.toHaveBeenCalled();
    const second = f.makeService('b');
    second.start({});
    try {
      await second.whenReady({}, {});
      await vi.advanceTimersByTimeAsync(hour);
      expect(f.handler).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ slotAt: at, catchUp: false }));
      await vi.advanceTimersByTimeAsync(24 * hour);
      expect(f.handler).toHaveBeenCalledTimes(1);
      expect(f.runs).toHaveLength(1);
    } finally {
      second.stop({});
    }
  });

  it('fires once on start when its instant passed while stopped, and never again', async () => {
    const missed = boot - 3 * hour;
    const f = fixture({ schedule: { ...onceSchedule, at: missed }, nextRunAt: missed });
    const first = f.makeService('a');
    first.start({});
    await first.whenReady({}, {});
    await vi.advanceTimersByTimeAsync(0);
    expect(f.handler).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ slotAt: missed, catchUp: true }));
    expect(f.routine.nextRunAt).toBeNull();
    f.completions[0]!({ status: 'succeeded' });
    await vi.advanceTimersByTimeAsync(0);
    first.stop({});
    // A later start sees no next run and does not fire it again.
    const second = f.makeService('b');
    second.start({});
    try {
      await second.whenReady({}, {});
      await vi.advanceTimersByTimeAsync(24 * hour);
      expect(f.handler).toHaveBeenCalledTimes(1);
      expect(f.routine.nextRunAt).toBeNull();
    } finally {
      second.stop({});
    }
  });

  it('is disabled through the store, with the revision it fired at, after its run succeeds', async () => {
    const f = fixture({ schedule: onceSchedule, nextRunAt: at });
    const service = f.makeService('a');
    service.start({});
    try {
      await service.whenReady({}, {});
      await vi.advanceTimersByTimeAsync(2 * hour);
      expect(f.setEnabled).not.toHaveBeenCalled();
      f.completions[0]!({ status: 'succeeded', summary: 'Reminded' });
      await vi.advanceTimersByTimeAsync(0);
      expect(f.runs[0]).toMatchObject({ status: 'succeeded', summary: 'Reminded' });
      expect(f.setEnabled).toHaveBeenCalledExactlyOnceWith({ id: 'r', enabled: false }, { expectedRevision: 1 });
      expect(f.routine).toMatchObject({ enabled: false, nextRunAt: null, revision: 2 });
      expect(f.log).not.toHaveBeenCalled();
    } finally {
      service.stop({});
    }
  });

  it('stays enabled with no next run after its run fails, and does not fire again', async () => {
    const f = fixture({ schedule: onceSchedule, nextRunAt: at });
    const service = f.makeService('a');
    service.start({});
    try {
      await service.whenReady({}, {});
      await vi.advanceTimersByTimeAsync(2 * hour);
      f.completions[0]!({ status: 'failed', error: 'The agent exited with code 1' });
      await vi.advanceTimersByTimeAsync(0);
      expect(f.runs[0]).toMatchObject({ status: 'failed', error: 'The agent exited with code 1' });
      expect(f.setEnabled).not.toHaveBeenCalled();
      expect(f.routine).toMatchObject({ enabled: true, nextRunAt: null });
      await vi.advanceTimersByTimeAsync(3 * 24 * hour);
      expect(f.handler).toHaveBeenCalledTimes(1);
    } finally {
      service.stop({});
    }
  });

  it('keeps an edit made while its run was going: the revision check refuses the disable and it is logged', async () => {
    const f = fixture({ schedule: onceSchedule, nextRunAt: at });
    const service = f.makeService('a');
    service.start({});
    try {
      await service.whenReady({}, {});
      await vi.advanceTimersByTimeAsync(2 * hour);
      f.routine.revision = 2; // edited by a person while the run was going
      f.completions[0]!({ status: 'succeeded' });
      await vi.advanceTimersByTimeAsync(0);
      expect(f.setEnabled).toHaveBeenCalledExactlyOnceWith({ id: 'r', enabled: false }, { expectedRevision: 1 });
      expect(f.routine).toMatchObject({ enabled: true, revision: 2 });
      expect(f.runs[0]?.status).toBe('succeeded');
      expect(f.record).toHaveBeenCalledWith(expect.objectContaining({ step: 'Disable finished once routine' }));
      expect(f.log).toHaveBeenCalledOnce();
    } finally {
      service.stop({});
    }
  });

  it('a successful manual run before the instant is a trial: the routine stays on and still fires at its instant', async () => {
    const f = fixture({ schedule: onceSchedule, nextRunAt: at });
    const service = f.makeService('a');
    service.start({});
    try {
      await service.whenReady({}, {});
      await service.runNow({ routineId: 'r' });
      f.completions[0]!({ status: 'succeeded' });
      await vi.advanceTimersByTimeAsync(0);
      expect(f.runs[0]).toMatchObject({ trigger: 'manual', status: 'succeeded' });
      expect(f.setEnabled).not.toHaveBeenCalled();
      expect(f.routine).toMatchObject({ enabled: true, nextRunAt: at });
      await vi.advanceTimersByTimeAsync(2 * hour);
      expect(f.handler).toHaveBeenCalledTimes(2);
      expect(f.handler.mock.calls[1]?.[0]).toMatchObject({ trigger: 'scheduled', slotAt: at });
      f.completions[1]!({ status: 'succeeded' });
      await vi.advanceTimersByTimeAsync(0);
      expect(f.setEnabled).toHaveBeenCalledExactlyOnceWith({ id: 'r', enabled: false }, { expectedRevision: 1 });
    } finally {
      service.stop({});
    }
  });

  it('without a store, a finished once routine stays enabled but cannot fire again', async () => {
    const f = fixture({ schedule: onceSchedule, nextRunAt: at, withStore: false });
    const service = f.makeService('a');
    service.start({});
    try {
      await service.whenReady({}, {});
      await vi.advanceTimersByTimeAsync(2 * hour);
      f.completions[0]!({ status: 'succeeded' });
      await vi.advanceTimersByTimeAsync(24 * hour);
      expect(f.routine).toMatchObject({ enabled: true, nextRunAt: null });
      expect(f.handler).toHaveBeenCalledTimes(1);
      expect(f.runs[0]?.status).toBe('succeeded');
    } finally {
      service.stop({});
    }
  });
});

describe('cron routines on the durable path', () => {
  it('fires "30 1 * * *" once across the 2026-11-01 Los Angeles fold, at the first 01:30', async () => {
    const pdt = Date.parse('2026-11-01T08:30:00.000Z'); // 01:30 PDT
    const pst = Date.parse('2026-11-01T09:30:00.000Z'); // 01:30 PST, the repeat of the same wall time
    const nextDay = Date.parse('2026-11-02T09:30:00.000Z');
    const f = fixture({ schedule: { kind: 'cron', expression: '30 1 * * *', timezone: 'America/Los_Angeles' }, nextRunAt: pdt });
    vi.setSystemTime(Date.parse('2026-11-01T07:00:00.000Z')); // midnight PDT
    const service = f.makeService('a');
    service.start({});
    try {
      await service.whenReady({}, {});
      await vi.advanceTimersByTimeAsync(pdt - Date.now());
      expect(f.handler).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ slotAt: pdt }));
      expect(f.routine.nextRunAt).toBe(nextDay);
      f.completions[0]!({ status: 'succeeded' });
      await vi.advanceTimersByTimeAsync(pst - Date.now() + 5 * minute);
      expect(f.handler).toHaveBeenCalledTimes(1);
      // A cron routine is not turned off by a successful run.
      expect(f.setEnabled).not.toHaveBeenCalled();
      expect(f.routine.enabled).toBe(true);
      await vi.advanceTimersByTimeAsync(nextDay - Date.now());
      expect(f.handler).toHaveBeenCalledTimes(2);
      expect(f.handler.mock.calls[1]?.[0]).toMatchObject({ slotAt: nextDay });
    } finally {
      service.stop({});
    }
  });
});

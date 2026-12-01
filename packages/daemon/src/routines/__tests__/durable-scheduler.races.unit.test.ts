import { afterEach, expect, it, vi } from 'vitest';
import { DurableScheduler } from '../durable-scheduler.js';
import { RoutinePausedError, ScheduledRunPersistenceError } from '../routine-errors.js';
import type { Routine, RoutineDurablePersistence } from '../types.js';

type Timer = { delayMs: number; callback: () => void; active: boolean };
type Input = ConstructorParameters<typeof DurableScheduler>[0];
const schedulers: DurableScheduler[] = [];
afterEach(() => {
  for (const scheduler of schedulers.splice(0)) scheduler.stop({});
  vi.restoreAllMocks();
});

function fixture({ onInterrupted = async () => {}, catchUpOnAssistantEnable = false }: {
  onInterrupted?: Input['onInterrupted']; catchUpOnAssistantEnable?: boolean;
}) {
  const clock = { now: 0 };
  const routine: Routine = { id: 'r', name: 'Brief', prompt: 'Brief', schedule: { kind: 'hourly', minute: 0 },
    target: { mode: 'create_each_run' }, skillId: null, agentId: null, context: {}, enabled: true,
    nextRunAt: 1000, lastRun: null, createdAt: 0, updatedAt: 0 };
  const rows = { routines: [routine] };
  const timers: Timer[] = [];
  const persistence: RoutineDurablePersistence = {
    list: vi.fn(() => rows.routines), insertRun: () => false, updateRun: () => {}, getLatestRun: () => null,
    claimDueSlot: () => ({ claimed: false, reason: 'slot-moved' }),
    setNextRunAt: ({ routineId, expected, nextRunAt }) => {
      const stored = rows.routines.find(item => item.id === routineId);
      if (!stored || stored.nextRunAt !== expected) return false;
      stored.nextRunAt = nextRunAt; return true;
    },
    listInFlight: () => [], markInterrupted: () => {}, acquireLease: vi.fn(() => true), releaseLease: vi.fn(),
  };
  const fireSlot = vi.fn<Input['fireSlot']>(async () => { routine.nextRunAt = 3_600_000; });
  const scheduler = new DurableScheduler({ persistence, holderId: 'owner', now: () => clock.now,
    monotonicNow: () => clock.now, timers: { schedule: ({ delayMs, callback }) => {
      const timer = { delayMs, callback, active: true }; timers.push(timer);
      return () => { timer.active = false; };
    } }, graceMs: 100, maxArmMs: 10_000, leaseTtlMs: 90_000,
    policy: { activeSlotVisibility: 'diagnostic-only', catchUpOnAssistantEnable },
    log: vi.fn(), onInterrupted, fireSlot, pendingRunIds: () => [],
  });
  schedulers.push(scheduler);
  return { scheduler, clock, routine, rows, timers, persistence, fireSlot };
}

/** A host may queue an elapsed timer before cancellation; cancellation still removes pending timers.
 * Take it out of the pending set FIRST, then change state, then deliver the already queued task. */
function queueTimer({ timers, delayMs }: { timers: Timer[]; delayMs: number }): () => void {
  const timer = timers.find(item => item.active && item.delayMs === delayMs);
  if (!timer) throw new Error(`no pending timer for ${delayMs}`);
  timer.active = false;
  return timer.callback;
}

async function deliver({ callback }: { callback: () => void }): Promise<void> {
  callback();
  // The timer port returns void; drain the promise continuations of the registered fire callback.
  await Promise.resolve();
  await Promise.resolve();
}

it.each([
  { creator: 'agent' as const, catchUpOnAssistantEnable: false, fires: true },
  { creator: 'person' as const, catchUpOnAssistantEnable: true, fires: true },
  { creator: 'person' as const, catchUpOnAssistantEnable: false, fires: false },
])('enable catch-up for $creator respects the host policy ($catchUpOnAssistantEnable)', async ({ creator, catchUpOnAssistantEnable, fires }) => {
  const f = fixture({ catchUpOnAssistantEnable });
  f.clock.now = 1000;
  f.routine.nextRunAt = 0;
  f.routine.createdByKind = creator;
  f.scheduler.start({}, { reason: 'enable' }); await f.scheduler.whenReady({});
  expect(f.fireSlot).toHaveBeenCalledTimes(fires ? 1 : 0);
  if (fires) {
    const current = f.fireSlot.mock.calls[0]![1].current;
    expect(f.fireSlot.mock.calls).toEqual([['r', { scheduledSlotAt: 0, catchUp: true, current }]]);
    expect(current()).toBe(true);
  }
  expect(f.routine.nextRunAt).toBe(3_600_000);
  expect(f.scheduler.nextRunAt({ routineId: 'r' })?.getTime()).toBe(3_600_000);
});

it('rescheduling while quiesced cannot rearm a routine, but starting again can', async () => {
  const f = fixture({});
  f.scheduler.start({}); await f.scheduler.whenReady({});
  f.scheduler.quiesce({});
  f.scheduler.rescheduleOne({ routineId: 'r' });
  expect(f.scheduler.nextRunAt({ routineId: 'r' })).toBeNull();
  f.scheduler.start({});
  expect(f.scheduler.nextRunAt({ routineId: 'r' })?.getTime()).toBe(1000);
  expect(f.fireSlot).not.toHaveBeenCalled();
});

it('an invalid persisted wall time clears its durable slot without arming a run', async () => {
  const f = fixture({});
  f.routine.nextRunAt = null;
  f.routine.schedule = { kind: 'daily', time: '25:00', timezone: 'UTC' };
  const setNextRunAt = vi.spyOn(f.persistence, 'setNextRunAt');
  f.scheduler.start({}); f.scheduler.start({}); await f.scheduler.whenReady({});
  expect(setNextRunAt).toHaveBeenCalledExactlyOnceWith({ routineId: 'r', expected: null, nextRunAt: null, holderId: 'owner', now: 0 }, {});
  expect(f.persistence.acquireLease).toHaveBeenCalledTimes(1);
  expect(f.scheduler.nextRunAt({ routineId: 'r' })).toBeNull();
  expect(f.fireSlot).not.toHaveBeenCalled();
  expect(f.timers.filter(timer => timer.active).map(timer => timer.delayMs)).toEqual([30_000]);
});

it.each(['quiesce', 'stop'] as const)('a seed CAS that triggers host %s cannot rearm the stored winner', async action => {
  const f = fixture({});
  f.routine.nextRunAt = null;
  vi.spyOn(f.persistence, 'setNextRunAt').mockImplementationOnce(() => {
    // A host store can synchronously notify shutdown subscribers before returning the lost CAS.
    f.routine.nextRunAt = 5000;
    if (action === 'quiesce') f.scheduler.quiesce({});
    else f.scheduler.stop({});
    return false;
  });
  f.scheduler.start({});
  await f.scheduler.whenReady({});
  expect(f.scheduler.leaseState({})).toBe(action === 'quiesce' ? 'owner' : 'stopped');
  expect(f.routine.nextRunAt).toBe(5000);
  expect(f.scheduler.nextRunAt({ routineId: 'r' })).toBeNull();
  expect(f.fireSlot).not.toHaveBeenCalled();
});

it('quiescing when the first due routine starts fences later routines in the same reconciliation', async () => {
  const f = fixture({});
  f.routine.nextRunAt = 0;
  f.rows.routines.push({ ...f.routine, id: 'second' });
  f.fireSlot.mockImplementationOnce(async () => { f.scheduler.quiesce({}); });
  f.scheduler.start({}); await f.scheduler.whenReady({});
  expect(f.fireSlot.mock.calls.map(([id]) => id)).toEqual(['r']);
  expect(f.fireSlot.mock.calls[0]![1].current()).toBe(false);
  expect(f.scheduler.nextRunAt({ routineId: 'r' })).toBeNull();
  expect(f.scheduler.nextRunAt({ routineId: 'second' })).toBeNull();
});

it('stopping during interruption recovery cannot arm any routine after the hook resolves', async () => {
  let release!: () => void;
  const hook = new Promise<void>(resolve => { release = resolve; });
  const f = fixture({ onInterrupted: () => hook });
  f.scheduler.start({});
  const onReady = vi.fn();
  void f.scheduler.whenReady({}).then(onReady);
  f.scheduler.stop({});
  release();
  await hook;
  await Promise.resolve();
  await Promise.resolve();
  expect(f.scheduler.leaseState({})).toBe('stopped');
  expect(f.scheduler.nextRunAt({ routineId: 'r' })).toBeNull();
  expect(f.persistence.list).not.toHaveBeenCalled();
  expect(onReady).not.toHaveBeenCalled();
  expect(f.fireSlot).not.toHaveBeenCalled();
  expect(f.timers.filter(timer => timer.active)).toEqual([]);
});

it('a failed queued passive retry revokes recovery even when the generation has not changed', async () => {
  let release!: () => void;
  const hook = new Promise<void>(resolve => { release = resolve; });
  const f = fixture({ onInterrupted: () => hook });
  vi.mocked(f.persistence.acquireLease).mockReturnValueOnce(false);
  f.scheduler.start({});
  const retry = queueTimer({ timers: f.timers, delayMs: 90_000 });
  f.scheduler.quiesce({});
  f.scheduler.start({});
  const onReady = vi.fn();
  void f.scheduler.whenReady({}).then(onReady);
  expect(f.scheduler.leaseState({})).toBe('owner');
  vi.mocked(f.persistence.acquireLease).mockReturnValueOnce(false);
  retry();
  release(); await hook; await Promise.resolve(); await Promise.resolve();
  expect(f.scheduler.leaseState({})).toBe('passive');
  expect(f.persistence.list).not.toHaveBeenCalled();
  expect(onReady).not.toHaveBeenCalled();
  expect(f.fireSlot).not.toHaveBeenCalled();
  expect(f.scheduler.nextRunAt({ routineId: 'r' })).toBeNull();
});

it('a heartbeat already queued before stop cannot reacquire or renew the released lease', async () => {
  const f = fixture({});
  f.scheduler.start({}); await f.scheduler.whenReady({});
  const heartbeat = queueTimer({ timers: f.timers, delayMs: 30_000 });
  f.scheduler.stop({});
  heartbeat();
  expect(f.persistence.acquireLease).toHaveBeenCalledExactlyOnceWith({ holderId: 'owner', now: 0, ttlMs: 90_000 }, {});
  expect(f.persistence.releaseLease).toHaveBeenCalledExactlyOnceWith({ holderId: 'owner' }, {});
  expect(f.scheduler.leaseState({})).toBe('stopped');
  expect(f.timers.filter(timer => timer.active)).toEqual([]);
});

it.each(['quiesce', 'restart', 'edit', 'lease-lost'] as const)(
  'a queued slot from before %s cannot fire after its claim rights change', async action => {
    const f = fixture({});
    f.scheduler.start({}); await f.scheduler.whenReady({});
    const slot = queueTimer({ timers: f.timers, delayMs: 1000 });
    if (action === 'lease-lost') {
      vi.mocked(f.persistence.acquireLease).mockReturnValue(false);
      queueTimer({ timers: f.timers, delayMs: 30_000 })();
    } else if (action === 'edit') f.scheduler.rescheduleOne({ routineId: 'r' });
    else {
      f.scheduler.quiesce({});
      if (action === 'restart') f.scheduler.start({});
    }
    f.clock.now = 1000;
    const readsBefore = vi.mocked(f.persistence.list).mock.calls.length;
    await deliver({ callback: slot });
    expect(f.fireSlot).not.toHaveBeenCalled();
    expect(f.persistence.list).toHaveBeenCalledTimes(readsBefore);
    expect(f.scheduler.leaseState({})).toBe(action === 'lease-lost' ? 'passive' : 'owner');
    expect(f.scheduler.nextRunAt({ routineId: 'r' })?.getTime() ?? null).toBe(
      action === 'edit' || action === 'restart' ? 1000 : null,
    );
  },
);

it('an elapsed slot reloads storage and drops a routine deleted without a notification', async () => {
  const f = fixture({});
  f.scheduler.start({}); await f.scheduler.whenReady({});
  f.rows.routines = [];
  f.clock.now = 1000;
  await deliver({ callback: queueTimer({ timers: f.timers, delayMs: 1000 }) });
  expect(f.fireSlot).not.toHaveBeenCalled();
  expect(f.scheduler.nextRunAt({ routineId: 'r' })).toBeNull();
  expect(f.timers.filter(timer => timer.active).map(timer => timer.delayMs)).toEqual([30_000]);
});

it('an elapsed slot fences an expired lease before calling the run port', async () => {
  const f = fixture({});
  f.scheduler.start({}); await f.scheduler.whenReady({});
  f.clock.now = 90_001;
  vi.mocked(f.persistence.acquireLease).mockReturnValue(false);
  await deliver({ callback: queueTimer({ timers: f.timers, delayMs: 1000 }) });
  expect(f.scheduler.leaseState({})).toBe('passive');
  expect(f.fireSlot).not.toHaveBeenCalled();
  expect(f.scheduler.nextRunAt({ routineId: 'r' })).toBeNull();
});

it.each(['gone', 'disabled', 'no-slot'] as const)('does not rearm a %s routine after the run port completes', async outcome => {
  const f = fixture({});
  f.routine.nextRunAt = 0;
  f.fireSlot.mockImplementationOnce(async () => {
    if (outcome === 'gone') f.rows.routines = [];
    else if (outcome === 'disabled') f.routine.enabled = false;
    else f.routine.nextRunAt = null;
  });
  f.scheduler.start({}); await f.scheduler.whenReady({});
  const current = f.fireSlot.mock.calls[0]![1].current;
  expect(f.fireSlot.mock.calls).toEqual([['r', { scheduledSlotAt: 0, catchUp: false, current }]]);
  expect(f.scheduler.nextRunAt({ routineId: 'r' })).toBeNull();
  expect(f.timers.filter(timer => timer.active).map(timer => timer.delayMs)).toEqual([30_000]);
});

it.each(['held', 'persistence'] as const)('does not retry a late %s refusal after quiescing', async kind => {
  let reject!: (error: Error) => void;
  const f = fixture({});
  f.routine.nextRunAt = 0;
  f.fireSlot.mockImplementationOnce(() => new Promise((_resolve, no) => { reject = no; }));
  f.scheduler.start({}); await f.scheduler.whenReady({});
  expect(f.fireSlot).toHaveBeenCalledOnce();
  f.scheduler.quiesce({});
  reject(kind === 'held' ? new RoutinePausedError({})
    : new ScheduledRunPersistenceError({ routineId: 'r', slotAt: 0, originalError: new Error('disk') }));
  await Promise.resolve(); await Promise.resolve();
  expect(f.scheduler.nextRunAt({ routineId: 'r' })).toBeNull();
  expect(f.timers.filter(timer => timer.active).map(timer => timer.delayMs)).toEqual([30_000]);
  expect(f.fireSlot).toHaveBeenCalledOnce();
});

it.each(['held', 'persistence', 'exhausted'] as const)('drops a queued %s retry after the routine is edited', async kind => {
  const f = fixture({});
  f.routine.nextRunAt = 0;
  f.fireSlot.mockRejectedValue(kind === 'held' ? new RoutinePausedError({})
    : new ScheduledRunPersistenceError({ routineId: 'r', slotAt: 0, originalError: new Error('disk') }));
  f.scheduler.start({}); await f.scheduler.whenReady({});
  if (kind === 'exhausted') {
    for (const delayMs of [1000, 2000, 4000, 8000, 16000]) {
      await deliver({ callback: queueTimer({ timers: f.timers, delayMs }) });
    }
  }
  const retry = queueTimer({ timers: f.timers, delayMs: kind === 'persistence' ? 1000 : 10_000 });
  const callsBefore = f.fireSlot.mock.calls.length;
  f.routine.nextRunAt = 5000;
  f.scheduler.rescheduleOne({ routineId: 'r' });
  const readsBefore = vi.mocked(f.persistence.list).mock.calls.length;
  await deliver({ callback: retry });
  expect(f.fireSlot).toHaveBeenCalledTimes(callsBefore);
  expect(f.persistence.list).toHaveBeenCalledTimes(readsBefore);
  expect(f.scheduler.nextRunAt({ routineId: 'r' })?.getTime()).toBe(5000);
});

import { afterEach, expect, it, vi } from 'vitest';
import { createDailyJob, createTimeoutScheduler } from '../../scheduler.js';

const day = 24 * 60 * 60 * 1000;
const before = new Date('2026-03-07T16:00:00Z');
const first = Date.parse('2026-03-07T17:00:00Z');
const second = Date.parse('2026-03-08T16:00:00Z');

function fixture() {
  vi.useFakeTimers();
  vi.setSystemTime(before);
  let slot: number | null = null;
  const run = vi.fn();
  const slots = {
    read: async () => slot,
    advance: async ({ expected, next }: { expected: number | null; next: number }) => {
      if (slot !== expected) return false;
      slot = next;
      return true;
    },
  };
  const create = () => createDailyJob({
    time: '09:00', timezone: 'America/Los_Angeles', timers: createTimeoutScheduler({}), slots, now: Date.now, run,
  });
  return { create, slots, run };
}

afterEach(() => { vi.useRealTimers(); });

it('fires at the same local hour across a daylight-saving transition', async () => {
  const { create, run, slots } = fixture();
  const job = create();
  await job.reconcile();
  expect(await slots.read()).toBe(first);
  expect(run).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(first - before.getTime());
  expect(run.mock.calls).toEqual([[{ slotAt: first, catchUp: false }]]);
  expect(await slots.read()).toBe(second);
  await vi.advanceTimersByTimeAsync(second - first);
  expect(run.mock.calls[1]).toEqual([{ slotAt: second, catchUp: false }]);
  job.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it('runs one missed slot across restart and competing workers', async () => {
  const { create, run, slots } = fixture();
  const previous = create();
  await previous.reconcile();
  previous.stop();
  vi.setSystemTime(second + day + 1_000);
  const left = create();
  const right = create();
  await Promise.all([left.reconcile(), right.reconcile()]);
  await vi.advanceTimersByTimeAsync(0);
  expect(run.mock.calls).toEqual([[{ slotAt: first, catchUp: true }]]);
  expect(await slots.read()).toBe(second + 2 * day);
  left.stop();
  right.stop();
});

it('treats small timer delays as ordinary work', async () => {
  const { create, run } = fixture();
  const job = create();
  await job.reconcile();
  vi.setSystemTime(first + 500);
  await job.reconcile();
  expect(run.mock.calls).toEqual([[{ slotAt: first, catchUp: false }]]);
  job.stop();
});

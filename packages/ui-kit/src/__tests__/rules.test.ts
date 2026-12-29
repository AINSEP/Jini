import { createToastService } from '../index.js';
import { describe, it, expect, vi } from 'vitest';
import { needs, planConfirm, createConfirmController, kitSpec, KIT_CONTRACT } from '../index.js';
describe('framework-free contract and confirmation rules', () => {
  it('declares implemented requirements and rejects planned or incompatible ones', () => {
    expect(needs({ id: 'composer', components: ['Button', 'TextArea'] }).components).toEqual(['Button', 'TextArea']);
    expect(() => needs({ id: 'future', components: ['Table'] })).toThrow('planned');
    expect(() => needs({ id: 'future', components: ['Button'] }, { contract: '^2' })).toThrow('incompatible');
    expect(() => needs({ id: 'future', components: ['Button'] }, { contract: '^1.1' })).toThrow('incompatible');
    expect(KIT_CONTRACT.version).toBe('1.0.0'); expect(kitSpec.Table.status).toBe('planned');
    expect(typeof window).toBe('undefined');
  });
  it('plans cancel-first focus and consequence labels without depending on an agent runtime', () => {
    const plan = planConfirm({ open: true, title: 'Delete record?', confirmLabel: 'Delete', tone: 'danger', agentHandle: 'erase', agentMayConfirm: false });
    expect(plan.initialFocus).toBe('cancel'); expect(plan.confirm).toBeUndefined();
    expect(plan.cancel?.handle).toBe('erase-cancel'); expect(plan.confirmLabel).toBe('Delete — Delete record?; cannot be undone');
    expect(planConfirm({ open: true, title: 'Change access?', confirmLabel: 'Apply', tone: 'warning' }).consequence).toBe('changes access, but is reversible');
  });
  it('reads current pending/open state, including when a view keeps stale handlers', async () => {
    let policy = { open: true, title: 'Delete?', confirmLabel: 'Delete', pending: true, agentMayConfirm: false };
    const onCancel = vi.fn(), onConfirm = vi.fn();
    const c = createConfirmController({ read: () => policy, onCancel, onConfirm });
    for (const reason of ['escape', 'backdrop', 'cancel-button', 'close'] as const) expect(c.requestDismiss({ reason })).toBe(false);
    expect(await c.confirm({})).toBe(false);
    policy = { ...policy, pending: false };
    expect(await c.confirm({ actor: 'agent' })).toBe(false);
    expect(await c.confirm({ actor: 'human' })).toBe(true); expect(onConfirm).toHaveBeenCalledTimes(1);
    policy = { ...policy, open: false };
    expect(await c.confirm({})).toBe(false); expect(c.requestDismiss({ reason: 'close' })).toBe(false); expect(onCancel).not.toHaveBeenCalled();
  });
  it('synchronously gates duplicate execution and every dismissal until settlement, then permits retry', async () => {
    let reject: (error: Error) => void = () => {};
    const onConfirm = vi.fn(() => new Promise<void>((_resolve, r) => { reject = r; })), onCancel = vi.fn();
    const c = createConfirmController({ read: () => ({ open: true, title: 'Delete?', confirmLabel: 'Delete' }), onConfirm, onCancel });
    const first = c.confirm({});
    expect(c.isExecuting({})).toBe(true); expect(await c.confirm({})).toBe(false);
    for (const reason of ['escape', 'backdrop', 'cancel-button', 'close'] as const) expect(c.requestDismiss({ reason })).toBe(false);
    reject(new Error('failed')); await expect(first).rejects.toThrow('failed');
    expect(c.isExecuting({})).toBe(false); expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(c.requestDismiss({ reason: 'close' })).toBe(true); expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('toast service ports', () => {
  it('publishes stable snapshots, replaces ids, schedules dismissal and disposes timers', () => {
    const scheduled = new Map<number, () => void>(); let next = 0;
    const cancel = vi.fn(({ ticket }: { ticket: unknown }) => { scheduled.delete(ticket as number); });
    const service = createToastService({}, { scheduler: { schedule: ({ run }) => { scheduled.set(++next, () => run({})); return next; }, cancel } });
    const listener = vi.fn(), unsubscribe = service.subscribe({ listener });
    expect(service.snapshot({})).toBe(service.snapshot({}));
    const id = service.push({ message: 'Saved' }); expect(service.snapshot({})).toEqual([{ id, message: 'Saved' }]);
    service.push({ message: 'Updated', durationMs: 0 }, { id }); expect(cancel).toHaveBeenCalledTimes(1);
    expect(service.snapshot({})).toEqual([{ id, message: 'Updated', durationMs: 0 }]);
    service.push({ message: 'Timed' }); scheduled.get(next)!();
    expect(service.snapshot({})).toHaveLength(1);
    unsubscribe(); service.dispose({}); expect(service.snapshot({})).toEqual([]);
    expect(() => service.push({ message: 'Too late' })).toThrow('disposed');
  });
  it('disposing cancels every pending auto-dismiss timer, so none fires into a disposed service', () => {
    const cancelled: unknown[] = [];
    const service = createToastService({}, { durationMs: 1000, scheduler: { schedule: ({ delayMs }) => `ticket-${delayMs}`, cancel: ({ ticket }) => { cancelled.push(ticket); } } });
    service.push({ message: 'first' }); service.push({ message: 'second', durationMs: 250 });
    service.dispose({});
    expect(cancelled).toEqual(['ticket-1000', 'ticket-250']);
  });
  it('without an injected scheduler, a toast dismisses itself on a real timer and dismiss cancels the timer', async () => {
    vi.useFakeTimers();
    try {
      const service = createToastService({});
      service.push({ message: 'auto', durationMs: 20 });
      const kept = service.push({ message: 'manual', durationMs: 20 });
      service.dismiss({ id: kept });
      expect(vi.getTimerCount()).toBe(1);
      vi.advanceTimersByTime(20);
      expect(service.snapshot({})).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
});

it('preserves the previous toast and timer if scheduling its replacement fails', () => {
  const cancel = vi.fn();
  const service = createToastService({}, { scheduler: {
    schedule: ({ delayMs }) => { if (delayMs === 10) throw new Error('unavailable'); return 1; }, cancel,
  } });
  const id = service.push({ message: 'Original' });
  const before = service.snapshot({});
  expect(() => service.push({ message: 'Replacement', durationMs: 10 }, { id })).toThrow('unavailable');
  expect(service.snapshot({})).toBe(before);
  expect(cancel).not.toHaveBeenCalled();
});

it('ignores an already queued dismissal after the same ID is replaced', () => {
  const callbacks: Array<() => void> = [];
  const service = createToastService({}, { scheduler: {
    schedule: ({ run }) => callbacks.push(() => run({})), cancel: vi.fn(),
  } });
  const id = service.push({ message: 'Original' });
  service.push({ message: 'Replacement' }, { id });
  callbacks[0]!();
  expect(service.snapshot({})).toEqual([{ id, message: 'Replacement' }]);
  callbacks[1]!();
  expect(service.snapshot({})).toEqual([]);
});

it('does not retain a toast or ticket if the scheduler runs immediately', () => {
  const cancel = vi.fn();
  const service = createToastService({}, { scheduler: {
    schedule: ({ run }) => { run({}); return 1; }, cancel,
  } });
  service.push({ message: 'Transient' });
  expect(service.snapshot({})).toEqual([]);
  service.dispose({});
  expect(cancel).not.toHaveBeenCalled();
});

it('releases listeners even if a dispose notification throws', () => {
  const service = createToastService({});
  const failure = new Error('Listener failed');
  const listener = vi.fn(() => { throw failure; });
  service.subscribe({ listener });

  expect(() => service.dispose({})).toThrow(failure);
  const lateListener = vi.fn();
  service.subscribe({ listener: lateListener });
  service.dispose({});

  expect(listener).toHaveBeenCalledTimes(1);
  expect(lateListener).not.toHaveBeenCalled();
});

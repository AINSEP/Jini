import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMcpIdleExitController } from '../client.js';

describe('createMcpIdleExitController', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('fires onIdle once after the idle window elapses', () => {
    vi.useFakeTimers();
    const onIdle = vi.fn();
    const c = createMcpIdleExitController({ idleMs: 1000, onIdle });
    vi.advanceTimersByTime(999);
    expect(onIdle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onIdle).toHaveBeenCalledTimes(1);
    c.dispose({});
  });

  it('noteActivity resets the idle timer', () => {
    vi.useFakeTimers();
    const onIdle = vi.fn();
    const c = createMcpIdleExitController({ idleMs: 1000, onIdle });
    vi.advanceTimersByTime(600);
    c.noteActivity({});
    vi.advanceTimersByTime(600);
    expect(onIdle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(400);
    expect(onIdle).toHaveBeenCalledTimes(1);
    c.dispose({});
  });

  it('defers idle while a request is in flight, then re-arms once it settles', async () => {
    vi.useFakeTimers();
    const onIdle = vi.fn();
    const c = createMcpIdleExitController({ idleMs: 1000, onIdle });
    let resolveFn!: (v: string) => void;
    const p = c.trackRequest({ fn: () => new Promise<string>((r) => { resolveFn = r; }) });
    // Timer fires while the request is still in flight -> re-schedule, no idle.
    vi.advanceTimersByTime(1000);
    expect(onIdle).not.toHaveBeenCalled();
    resolveFn('done');
    await expect(p).resolves.toBe('done');
    // Now idle again from a clean re-arm.
    vi.advanceTimersByTime(1000);
    expect(onIdle).toHaveBeenCalledTimes(1);
    c.dispose({});
  });

  it('does not re-arm while other requests remain in flight', async () => {
    vi.useFakeTimers();
    const onIdle = vi.fn();
    const c = createMcpIdleExitController({ idleMs: 1000, onIdle });
    let r1!: (v: string) => void;
    let r2!: (v: string) => void;
    const p1 = c.trackRequest({ fn: () => new Promise<string>((r) => { r1 = r; }) });
    const p2 = c.trackRequest({ fn: () => new Promise<string>((r) => { r2 = r; }) });
    r1('a');
    await expect(p1).resolves.toBe('a');
    // One request still in flight, so no idle should be scheduled/fire yet.
    vi.advanceTimersByTime(1000);
    expect(onIdle).not.toHaveBeenCalled();
    r2('b');
    await expect(p2).resolves.toBe('b');
    c.dispose({});
  });

  it('after dispose, trackRequest runs directly, noteActivity is a no-op, and re-dispose is safe', async () => {
    vi.useFakeTimers();
    const onIdle = vi.fn();
    const c = createMcpIdleExitController({ idleMs: 1000, onIdle });
    c.dispose({});
    await expect(c.trackRequest({ fn: () => 'direct' })).resolves.toBe('direct');
    c.noteActivity({});
    c.dispose({});
    vi.advanceTimersByTime(5000);
    expect(onIdle).not.toHaveBeenCalled();
  });

  describe('idleMs validation (SEC-RB-011)', () => {
    it.each([-1, 0, NaN, Infinity, -Infinity, 1.5, 0.5])(
      'rejects an invalid idleMs (%p)',
      (bad) => {
        expect(() => createMcpIdleExitController({ idleMs: bad, onIdle: () => {} })).toThrow(RangeError);
      },
    );

    it('rejects a non-number idleMs', () => {
      expect(() =>
        createMcpIdleExitController({ idleMs: 'nope' as unknown as number, onIdle: () => {} }),
      ).toThrow(RangeError);
      expect(() =>
        createMcpIdleExitController({ idleMs: null as unknown as number, onIdle: () => {} }),
      ).toThrow(RangeError);
    });

    it('accepts the minimum valid idleMs (1ms)', () => {
      vi.useFakeTimers();
      const onIdle = vi.fn();
      const c = createMcpIdleExitController({ idleMs: 1, onIdle });
      vi.advanceTimersByTime(1);
      expect(onIdle).toHaveBeenCalledTimes(1);
      c.dispose({});
    });

    it('clamps an excessively large idleMs to the 24h ceiling instead of scheduling an effectively-infinite timer', () => {
      vi.useFakeTimers();
      const onIdle = vi.fn();
      const c = createMcpIdleExitController({ idleMs: Number.MAX_SAFE_INTEGER, onIdle });
      vi.advanceTimersByTime(24 * 60 * 60 * 1000);
      expect(onIdle).toHaveBeenCalledTimes(1);
      c.dispose({});
    });
  });

  describe('trackRequest does not needlessly reschedule the idle timer (SEC-RB-011)', () => {
    it('does not call setTimeout when a request starts; only completion reschedules', async () => {
      vi.useFakeTimers();
      const onIdle = vi.fn();
      const c = createMcpIdleExitController({ idleMs: 1000, onIdle });
      const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
      setTimeoutSpy.mockClear();
      let resolveFn!: (v: string) => void;
      const p = c.trackRequest({ fn: () => new Promise<string>((r) => { resolveFn = r; }) });
      expect(setTimeoutSpy).not.toHaveBeenCalled();
      resolveFn('done');
      await expect(p).resolves.toBe('done');
      expect(setTimeoutSpy).toHaveBeenCalledTimes(1); // only the completion-triggered reschedule
      c.dispose({});
    });

    it('still defers idle correctly while in flight even without the start-of-request reschedule', () => {
      vi.useFakeTimers();
      const onIdle = vi.fn();
      const c = createMcpIdleExitController({ idleMs: 1000, onIdle });
      let resolveFn!: (v: string) => void;
      void c.trackRequest({ fn: () => new Promise<string>((r) => { resolveFn = r; }) });
      vi.advanceTimersByTime(1000);
      expect(onIdle).not.toHaveBeenCalled(); // deferred: inFlight > 0 re-arms on fire
      resolveFn('done');
      c.dispose({});
    });
  });
});

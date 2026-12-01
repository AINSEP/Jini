import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyRunCloseStatus, createInactivityWatchdog } from '../close-status.js';

describe('classifyRunCloseStatus', () => {
  it('classifies cancellation ahead of exit code, even when the code looks successful', () => {
    expect(classifyRunCloseStatus({ cancelRequested: true, code: 0 })).toBe('cancelled');
    expect(classifyRunCloseStatus({ cancelRequested: true, code: 1 }, { signal: 'SIGTERM' })).toBe('cancelled');
  });

  it('classifies exit code 0 (no cancellation) as succeeded', () => {
    expect(classifyRunCloseStatus({ cancelRequested: false, code: 0 })).toBe('succeeded');
  });

  it('classifies any non-zero or null exit code (no cancellation) as failed', () => {
    expect(classifyRunCloseStatus({ cancelRequested: false, code: 1 })).toBe('failed');
    expect(classifyRunCloseStatus({ cancelRequested: false, code: null }, { signal: 'SIGKILL' })).toBe('failed');
  });
});

describe('createInactivityWatchdog', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('fires onTimeout once after timeoutMs of no activity', () => {
    const onTimeout = vi.fn();
    createInactivityWatchdog({ timeoutMs: 1_000, onTimeout });
    vi.advanceTimersByTime(999);
    expect(onTimeout).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });

  it('noteActivity() resets the window so onTimeout only fires timeoutMs after the LAST activity', () => {
    const onTimeout = vi.fn();
    const watchdog = createInactivityWatchdog({ timeoutMs: 1_000, onTimeout });
    vi.advanceTimersByTime(700);
    watchdog.noteActivity({});
    vi.advanceTimersByTime(700);
    expect(onTimeout).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });

  it('cancel() permanently disarms the watchdog', () => {
    const onTimeout = vi.fn();
    const watchdog = createInactivityWatchdog({ timeoutMs: 1_000, onTimeout });
    watchdog.cancel({});
    vi.advanceTimersByTime(10_000);
    expect(onTimeout).not.toHaveBeenCalled();
  });
});

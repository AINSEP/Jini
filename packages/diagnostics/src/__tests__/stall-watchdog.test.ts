import { describe, expect, it, vi } from 'vitest';
import { createStallWatchdog } from '../stall-watchdog.js';

function setup(report = vi.fn<(event: { operation: string; durationMs: number }) => void>()) {
  let time = 100;
  const watchdog = createStallWatchdog({
    now: () => time,
    intervalMs: 25,
    thresholdMs: 200,
    report,
  });
  return { ...watchdog, report, setTime: (at: number) => { time = at; } };
}

describe('createStallWatchdog', () => {
  it('reports only the rounded excess over the sample interval', () => {
    const { sample, setTime, report } = setup();
    setTime(125);
    sample();
    setTime(350.1);
    sample();
    setTime(375.1);
    sample();
    expect(report.mock.calls).toEqual([[{ operation: 'event_loop', durationMs: 201 }]]);
  });

  it('does not report a sample or span at exact threshold equality', () => {
    const { sample, measure, setTime, report } = setup();
    setTime(325);
    sample();
    const result = {};
    expect(measure({
      operation: 'work',
      work: () => { setTime(525); return result; },
    })).toBe(result);
    expect(report).not.toHaveBeenCalled();
  });

  it('reports a qualifying inner span on throw without repeating it in the outer span or sample', () => {
    const { sample, measure, setTime, report } = setup();
    const failure = new Error('original');
    expect.assertions(2);
    try {
      measure({
        operation: 'outer',
        work: () => {
          setTime(125);
          try {
            measure({ operation: 'inner', work: () => { setTime(326.25); throw failure; } });
          } finally {
            setTime(450);
          }
        },
      });
    } catch (error) {
      expect(error).toBe(failure);
    }
    sample();
    setTime(675.25);
    sample();
    expect(report.mock.calls).toEqual([
      [{ operation: 'inner', durationMs: 202 }],
      [{ operation: 'event_loop', durationMs: 201 }],
    ]);
  });

  it('allows a qualifying outer span after short inner work and later independent spans', () => {
    const { measure, setTime, report } = setup();
    measure({
      operation: 'outer',
      work: () => {
        measure({ operation: 'short', work: () => { setTime(200); } });
        setTime(310);
      },
    });
    measure({ operation: 'later', work: () => { setTime(520); } });
    expect(report.mock.calls).toEqual([
      [{ operation: 'outer', durationMs: 210 }],
      [{ operation: 'later', durationMs: 210 }],
    ]);
  });

  it('preserves results and throws when the reporter fails, without retrying attribution', () => {
    const report = vi.fn(() => { throw new Error('observer'); });
    const { sample, measure, setTime } = setup(report);
    const result = {};
    const failure = new Error('work failed');
    expect.assertions(5);
    expect(measure({
      operation: 'result',
      work: () => { setTime(400); return result; },
    })).toBe(result);
    sample();
    expect(report).toHaveBeenCalledTimes(1);
    try {
      measure({ operation: 'throw', work: () => { setTime(700); throw failure; } });
    } catch (error) {
      expect(error).toBe(failure);
    }
    sample();
    setTime(1000);
    expect(sample).not.toThrow();
    expect(report.mock.calls).toEqual([
      [{ operation: 'result', durationMs: 300 }],
      [{ operation: 'throw', durationMs: 300 }],
      [{ operation: 'event_loop', durationMs: 275 }],
    ]);
  });

  it('resets the sample anchor and attribution on a backwards clock', () => {
    const { sample, measure, setTime, report } = setup();
    measure({ operation: 'old', work: () => { setTime(500); } });
    setTime(10);
    sample();
    setTime(236);
    sample();
    expect(report.mock.calls).toEqual([
      [{ operation: 'old', durationMs: 400 }],
      [{ operation: 'event_loop', durationMs: 201 }],
    ]);
  });

  it('discards a span that straddles a clock reset observed inside the work', () => {
    const { sample, measure, setTime, report } = setup();
    measure({
      operation: 'across_reset',
      work: () => {
        setTime(10);
        sample();
        setTime(400);
      },
    });
    sample();
    expect(report.mock.calls).toEqual([[{ operation: 'event_loop', durationMs: 365 }]]);
  });

  it('returns a promise unchanged and ignores time spent awaiting it', async () => {
    const { measure, setTime, report } = setup();
    const pending = Promise.withResolvers<string>();
    const result = measure({ operation: 'promise', work: () => pending.promise });
    expect(result).toBe(pending.promise);
    setTime(1_000);
    pending.resolve('done');
    await expect(result).resolves.toBe('done');
    expect(report).not.toHaveBeenCalled();
  });
});

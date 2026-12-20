import { describe, expect, it, vi } from 'vitest';
import { CRON_SEARCH_DAYS, nextCronRunAt, parseCron } from '../cron.js';

describe('cron expression lengths', () => {
  const atNormalizedLimit = '0'.repeat(248) + ' 0 * * *';

  it('accepts the exact raw and normalized boundaries and trims outer whitespace', () => {
    const raw = ' ' + String.fromCharCode(9) + atNormalizedLimit.padEnd(1022);
    expect(raw).toHaveLength(1024);
    expect(parseCron(raw).expression).toBe(atNormalizedLimit);
    expect(parseCron(raw).minutes).toEqual([0]);
  });

  it('rejects the raw limit before trimming', () => {
    expect(() => parseCron(atNormalizedLimit.padEnd(1025))).toThrow(expect.objectContaining({
      code: 'ROUTINE_CRON_INVALID',
      message: 'ROUTINE_CRON_INVALID: a raw cron expression must be at most 1024 characters; this one has 1025',
    }));
  });

  it('rejects the normalized limit after trimming', () => {
    expect(() => parseCron(' 0' + atNormalizedLimit + ' ')).toThrow(expect.objectContaining({
      code: 'ROUTINE_CRON_INVALID',
      message: 'ROUTINE_CRON_INVALID: a cron expression must be at most 256 characters; this one has 257',
    }));
  });
});

describe('cron search bounds', () => {
  it.each([-1, CRON_SEARCH_DAYS + 1, 0.5, NaN, Infinity, -Infinity])('rejects searchDays %s before reading the clock', (searchDays) => {
    const rule = parseCron('* * * * *');
    const now = new Date('2026-01-01T00:00:00Z');
    const readClock = vi.spyOn(now, 'getTime').mockImplementation(() => { throw new Error('unexpected clock read'); });
    expect(() => nextCronRunAt({ rule, timezone: 'UTC', now }, { searchDays })).toThrow(expect.objectContaining({
      code: 'ROUTINE_CRON_SEARCH_DAYS_INVALID',
    }));
    expect(readClock).not.toHaveBeenCalled();
  });
});

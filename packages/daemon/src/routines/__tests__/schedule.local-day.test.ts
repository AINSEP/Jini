import { describe, expect, it } from 'vitest';
import { localDayStart, partsInTimezone } from '../schedule.js';

describe('localDayStart', () => {
  it.each([
    ['the previous UTC date in a fractional-offset zone', 'Asia/Kathmandu', '2026-01-01T04:00:00Z', '2025-12-31T18:15:00.000Z'],
    ['the previous local date west of UTC', 'America/Los_Angeles', '2026-01-01T03:00:00Z', '2025-12-31T08:00:00.000Z'],
    ['the offset at midnight, not the offset after a transition', 'America/New_York', '2026-03-08T18:00:00Z', '2026-03-08T05:00:00.000Z'],
    ['the first valid time when midnight is skipped', 'America/Sao_Paulo', '2018-11-04T18:00:00Z', '2018-11-04T03:00:00.000Z'],
    ['the earlier occurrence when midnight repeats', 'America/Havana', '2026-11-01T18:00:00Z', '2026-11-01T04:00:00.000Z'],
  ])('uses %s', (_name, timezone, instant, expected) => {
    expect(localDayStart({ timezone, atUtc: new Date(instant) })?.toISOString()).toBe(expected);
  });

  it('finds the first millisecond of the date after a gap with a sub-minute offset', () => {
    const timezone = 'Africa/Monrovia';
    const start = localDayStart({ timezone, atUtc: new Date('1972-01-07T00:44:30.001Z') });
    expect(start).toEqual(new Date('1972-01-07T00:44:30.000Z'));
    expect(partsInTimezone({ timezone, atUtc: new Date(start!.getTime() - 1) }).day).toBe(6);
  });
});

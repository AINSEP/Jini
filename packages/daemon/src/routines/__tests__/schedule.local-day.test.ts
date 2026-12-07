import { describe, expect, it } from 'vitest';
import { localDayStart } from '../schedule.js';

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
});

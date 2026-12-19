import { expect, it } from 'vitest';
import { fixedWallTime, tzWallToUtcCandidates, tzWallToUtcGapFallback } from '../timezone.js';

const gap = { timezone: 'America/New_York', year: 2026, month: 3, day: 8, hour: 2, minute: 30 };

it('resolves a missing fixed time at the transition, preserving the legacy offset fallback separately', () => {
  expect(tzWallToUtcCandidates(gap)).toEqual([]);
  expect(fixedWallTime(gap)?.toISOString()).toBe('2026-03-08T07:00:00.000Z');
  expect(tzWallToUtcGapFallback(gap)?.toISOString()).toBe('2026-03-08T07:30:00.000Z');
});

it('selects the first of both real instants in a fold', () => {
  const fold = { ...gap, month: 11, day: 1, hour: 1 };
  expect(tzWallToUtcCandidates(fold).map(at => at.toISOString())).toEqual([
    '2026-11-01T05:30:00.000Z', '2026-11-01T06:30:00.000Z',
  ]);
  expect(fixedWallTime(fold)?.toISOString()).toBe('2026-11-01T05:30:00.000Z');
});

it('returns no instant for an unknown timezone', () => {
  const invalid = { ...gap, timezone: 'Mars/Base' };
  expect(fixedWallTime(invalid)).toBeNull();
  expect(tzWallToUtcGapFallback(invalid)).toBeNull();
});

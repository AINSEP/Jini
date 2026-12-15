import { expect, it } from 'vitest';
import { describeSkippedSlots, MISSED_SLOT_COUNT_LIMIT, missedSlotWindow } from '../missed-slots.js';

const hour = 3_600_000;
const first = Date.UTC(2026, 10, 24, 13);

it('counts every slot from the first missed one up to and including now', () => {
  expect(missedSlotWindow({ schedule: { kind: 'hourly', minute: 0 }, firstSlotAt: first, now: first + 119 * hour }))
    .toEqual({ missedCount: 120, firstSlotAt: first, lastSlotAt: first + 119 * hour, capped: false });
});

it('a once routine misses its one slot', () => {
  const schedule = { kind: 'once', at: first, timezone: 'UTC' } as const;
  expect(missedSlotWindow({ schedule, firstSlotAt: first, now: first + 48 * hour }))
    .toEqual({ missedCount: 1, firstSlotAt: first, lastSlotAt: first, capped: false });
});

it('stops counting at the limit and says so', () => {
  const window = missedSlotWindow({ schedule: { kind: 'hourly', minute: 0 }, firstSlotAt: first, now: first + 500 * hour }, { limit: 50 });
  expect(window).toEqual({ missedCount: 50, firstSlotAt: first, lastSlotAt: first + 49 * hour, capped: true });
  expect(describeSkippedSlots(window)).toBe('Skipped at least 50 missed runs: this routine is set to skip runs it missed.');
});

it('a slot count exactly at the limit is not capped', () => {
  expect(missedSlotWindow({ schedule: { kind: 'hourly', minute: 0 }, firstSlotAt: first, now: first + 49 * hour }, { limit: 50 }))
    .toEqual({ missedCount: 50, firstSlotAt: first, lastSlotAt: first + 49 * hour, capped: false });
});

it('the default limit bounds a 60-day sleep on an hourly routine', () => {
  expect(MISSED_SLOT_COUNT_LIMIT).toBe(1_000);
  const window = missedSlotWindow({ schedule: { kind: 'hourly', minute: 0 }, firstSlotAt: first, now: first + 60 * 24 * hour });
  expect(window).toEqual({ missedCount: 1_000, firstSlotAt: first, lastSlotAt: first + 999 * hour, capped: true });
});

it('counts cron slots the same way', () => {
  const schedule = { kind: 'cron', expression: '*/15 * * * *', timezone: 'UTC' } as const;
  expect(missedSlotWindow({ schedule, firstSlotAt: first, now: first + 2 * hour + 5 * 60_000 }))
    .toEqual({ missedCount: 9, firstSlotAt: first, lastSlotAt: first + 2 * hour, capped: false });
});

it('describes one missed run in the singular', () => {
  expect(describeSkippedSlots({ missedCount: 1, capped: false })).toBe('Skipped 1 missed run: this routine is set to skip runs it missed.');
});

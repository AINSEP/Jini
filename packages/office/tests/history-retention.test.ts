import { expect, it } from 'vitest';
import { defaultHistoryRetention, previewHistoryRetention } from '../src/storage.js';

const day = 86_400_000;

it('proposes only old redundant snapshots and keeps the newest, named and live undo versions', () => {
  const now = 100 * day;
  const history = [
    { revision: 1, savedAt: day },
    { revision: 2, savedAt: day, name: 'Original' },
    { revision: 3 },
    { revision: 4, savedAt: 50 * day },
    { revision: 5, savedAt: 50 * day + 100 },
    { revision: 6, savedAt: 51 * day },
    { revision: 7, savedAt: 99 * day },
    ...Array.from({ length: 20 }, (_, index) => ({ revision: 8 + index, savedAt: now - 10 })),
  ];
  expect(previewHistoryRetention({ history, now, protectedRevisions: new Set([6]) })).toEqual([0, 3]);
  expect(defaultHistoryRetention).toEqual({ fullDays: 1, dailyDays: 90, newest: 20 });
});

it('honors explicit windows without assuming that old unstamped snapshots can be deleted', () => {
  const history = [{ revision: 1 }, { revision: 2, savedAt: 1 }, { revision: 3, savedAt: 2 }];
  expect(previewHistoryRetention({ history, now: day, policy: { fullDays: 0, dailyDays: 0, newest: 1 } })).toEqual([1]);
});

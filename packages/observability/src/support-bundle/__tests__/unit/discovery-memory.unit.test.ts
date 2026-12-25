import { expect, it } from 'vitest';
import { aggregateProcessMemory } from '../../../memory-growth.js';

it('aggregates partial heap observations before rounding and ignores duplicate process samples', () => {
  expect(aggregateProcessMemory({ processes: [
    { id: 1, kind: 'worker', rssBytes: 400_000 },
    { id: 2, kind: 'worker', rssBytes: 400_000, heapUsedBytes: 400_000 },
    { id: 3, kind: 'worker', rssBytes: 400_000, heapUsedBytes: 400_000 },
    { id: 2, kind: 'worker', rssBytes: 9_000_000, heapUsedBytes: 9_000_000 },
  ] })).toEqual([{ kind: 'worker', count: 3, rssBytes: 1_200_000, rssMb: 1, heapUsedBytes: 800_000, heapUsedMb: 1 }]);
});

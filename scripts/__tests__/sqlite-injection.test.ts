import { expect, test } from 'vitest';
import { debtGrowth, applyDebt } from '../lib/injection-debt.js';

test('the SQLite compatibility import can move once to lazy loading without adding an edge', () => {
  const entry = {
    rule: 'L5-injected-edge', file: 'packages/chat/src/store/sqlite/index.ts',
    spec: '@jini-ai/db/kernel/sqlite', kind: 'import', count: 1, lane: 'L-STORAGE',
  };
  const base = [entry];
  const lazy = { ...entry, kind: 'dynamic' };
  const finding = { ...lazy, reason: 'kernel' };
  expect(debtGrowth({ base, debt: [lazy] })).toEqual([]);
  expect(debtGrowth({ base, debt: [lazy, entry] })).toHaveLength(1);
  expect(debtGrowth({ base, debt: [{ ...lazy, count: 2 }] })).toHaveLength(1);
  expect(applyDebt({ debt: [lazy], findings: [finding, finding] })).toHaveLength(1);
});

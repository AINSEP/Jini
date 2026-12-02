import { expect, test, vi } from 'vitest';
import { entityKey } from '../entity-key.js';
import { overwriteReplanIsConsistent } from '../replan.js';
import { toPublishReportRowCores } from '../report-rows.js';
import type { PublishContentReport } from '../contract.js';

// A browser report must not load planner modules, including through the shared entity key.
vi.mock('../../plan-rows.js', () => { throw new Error('UI loaded server plan rows'); });

test('UI reports and re-planning share the client-safe entity key', () => {
  const report: PublishContentReport = { refused: false, refusalReason: null, applyOrder: ['page'], rows: [
    { entityType: 'page', entityId: 'home', entityLabel: 'Home', outcome: 'forced', writes: true, reason: null },
  ] };
  const key = entityKey({ entityType: 'page', entityId: 'home' });
  expect(key).toBe('page:home');
  expect(toPublishReportRowCores({ report }).map(row => row.key)).toEqual([key]);
  expect(overwriteReplanIsConsistent({ shown: report, next: report, tickedKeys: new Set([key]), changing: new Set([key]) })).toBe(true);
  expect(overwriteReplanIsConsistent({ shown: report, next: { ...report, rows: [] }, tickedKeys: new Set([key]), changing: new Set([key]) })).toBe(false);
});

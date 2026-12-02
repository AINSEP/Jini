import { expect, it } from 'vitest';
import { storageSummary } from '../storage-summary.js';
import type { StorageReport } from '../api/storage-api.js';

const format = (bytes: number | null) => bytes === null ? 'unknown' : `${bytes} bytes`;
const amount = (bytes: number | null, kind: 'yours' | 'automatic' | 'report-only') => ({ bytes, knownBytes: bytes ?? 7, files: 1, class: kind });

it('adds raw bytes across categories before formatting the total and each class', () => {
  const report: StorageReport = { lastPass: null, categories: { uploads: amount(1540, 'yours'), screenshots: amount(530, 'yours'), cache: amount(80, 'automatic'), exports: amount(20, 'report-only') } };
  expect(storageSummary(report, format)).toEqual({ total: '2170 bytes', groups: { yours: '2070 bytes', automatic: '80 bytes', shown: '20 bytes' } });
});

it('returns measured zeros for a successfully loaded empty report', () => {
  expect(storageSummary({ lastPass: null, categories: {} }, format)).toEqual({ total: '0 bytes', groups: { yours: '0 bytes', automatic: '0 bytes', shown: '0 bytes' } });
});

it('never presents a partial knownBytes count as a complete total', () => {
  const report: StorageReport = { lastPass: null, categories: { partial: amount(null, 'yours'), uploads: amount(4, 'yours'), cache: amount(12, 'automatic') } };
  expect(storageSummary(report, format)).toEqual({ total: 'unknown', groups: { yours: 'unknown', automatic: '12 bytes', shown: '0 bytes' } });
});

it('keeps a group unknown when an unmeasurable category follows a measured one', () => {
  const report: StorageReport = { lastPass: null, categories: { uploads: amount(4, 'yours'), partial: amount(null, 'yours') } };
  expect(storageSummary(report, format)).toEqual({ total: 'unknown', groups: { yours: 'unknown', automatic: '0 bytes', shown: '0 bytes' } });
});

it('accounts for unknown locations even if every listed category could be measured', () => {
  expect(storageSummary({ lastPass: null, unknownLocations: 1, categories: { cache: amount(12, 'automatic') } }, format)).toEqual({ total: 'unknown', groups: { yours: '0 bytes', automatic: '12 bytes', shown: '0 bytes' } });
});

import type { StorageReport } from './api/storage-api.js';

export const STORAGE_KINDS = ['yours', 'automatic', 'shown'] as const;
export type StorageKind = typeof STORAGE_KINDS[number];
export interface StorageSummary { total: string; groups: Record<StorageKind, string> }

/** Sum raw measurements, never rounded/localized display strings. Unknown is never zero. */
export function storageSummary(report: StorageReport, format: (bytes: number | null) => string): StorageSummary {
  const groups: Record<StorageKind, number | null> = { yours: 0, automatic: 0, shown: 0 };
  for (const amount of Object.values(report.categories)) {
    const kind = amount.class === 'report-only' ? 'shown' : amount.class;
    const previous = groups[kind];
    groups[kind] = previous === null || amount.bytes === null ? null : previous + amount.bytes;
  }
  const amounts = Object.values(groups);
  const total = report.unknownLocations || amounts.includes(null) ? null : amounts.reduce<number>((sum, bytes) => sum + (bytes ?? 0), 0);
  return { total: format(total), groups: { yours: format(groups.yours), automatic: format(groups.automatic), shown: format(groups.shown) } };
}

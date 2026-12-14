/** Headless capabilities and admission for the initial, single-series Recharts implementation, which now also draws multi-series bar and line charts, axis titles and number formats (2026-12-14). */
import type { ChartSpec } from '@jini-ai/core/contracts/charts';
export const RECHARTS_PROVIDER_ID = 'plugin.recharts';
export const RECHARTS_KINDS = ['bar', 'line', 'pie'] as const;

/** Reject chart shapes the single-series renderer cannot represent. O(1) time/space.
 * (It stopped being single-series on 2026-12-14: now only unknown kinds, no category axis, no series, or a multi-series pie (a donut
 * shows one share per category) are refused, and axes and formats are drawn, so never rejected.) */
function hasUnsupportedRechartsShape({ spec }: { spec: ChartSpec }, _options: Record<string, never> = {}): boolean {
  return !RECHARTS_KINDS.some((kind) => kind === spec.kind) || spec.series.length === 0 || !spec.categoryKey || (spec.kind === 'pie' && spec.series.length !== 1);
}

/** Do not claim specifications this artifact would render incompletely. Other providers may own
 * additional kinds, multiple series or richer axes/formats without changing the neutral contract.
 * Every series needs a finite number in every row.
 * @complexity O(rows x series) time, O(1) extra space.
 */
export function supportsRechartsSpec({ spec }: { spec: ChartSpec }, _options: Record<string, never> = {}): boolean {
  if (hasUnsupportedRechartsShape({ spec }) || spec.data.length === 0) return false;
  const seriesValues = spec.series.map(({ key }) => spec.data.map(row => row[key]));
  if (!seriesValues.every((values) => values.every((value): value is number => typeof value === 'number' && Number.isFinite(value)))) return false;
  // A pie needs actual non-negative shares; the host table preserves data it cannot draw.
  return spec.kind !== 'pie' || (seriesValues[0]!.every(value => (value as number) >= 0) && seriesValues[0]!.some(value => (value as number) > 0));
}

/** Headless capabilities and admission for the initial, single-series Recharts implementation, which now also draws multi-series bar and line charts, axis titles and number formats (2026-12-14). */
import { chartColumnValue, type ChartSpec } from '@jini-ai/core/contracts/charts';
export const RECHARTS_PROVIDER_ID = 'plugin.recharts';
export const RECHARTS_KINDS = ['bar', 'line', 'pie'] as const;

/** Reject chart shapes the single-series renderer cannot represent. O(1) time/space.
 * (It stopped being single-series on 2026-12-14: now only unknown kinds, no category axis, no series, or a multi-series pie (a donut
 * shows one share per category) are refused, and axes and formats are drawn, so never rejected.) */
function hasUnsupportedRechartsShape({ spec }: { spec: ChartSpec }, _options: Record<string, never> = {}): boolean {
  return !RECHARTS_KINDS.some((kind) => kind === spec.kind) || spec.series.length === 0 || !spec.categoryKey || (spec.kind === 'pie' && spec.series.length !== 1);
}

/** The first cell no series can draw, described for an error message; data rows count from 1.
 * A null cell is a gap on bar and line charts. A pie omits a blank share only for a column with an explicit policy.
 * @complexity O(rows x series) time, O(1) extra space.
 */
export function rechartsCellProblem({ spec }: { spec: ChartSpec }, _options: Record<string, never> = {}): string | undefined {
  const gaps = spec.kind !== 'pie';
  for (const [index, row] of spec.data.entries()) {
    const bad = spec.series.find(({ key }) => {
      const value = chartColumnValue({ spec, key, value: row[key] });
      const gapAllowed = gaps || spec.columns?.[key]?.missing === 'gap';
      return !(Number.isFinite(value) || (gapAllowed && value === null));
    });
    if (bad) return `data row ${index + 1}, column "${bad.key}" must be a finite number${gaps ? ' or null' : ''}`;
  }
  return undefined;
}

/** Do not claim specifications this artifact would render incompletely. Other providers may own
 * additional kinds, multiple series or richer axes/formats without changing the neutral contract.
 * Every series needs a finite number or a gap in every row, and something to draw.
 * @complexity O(rows x series) time and transient space.
 */
export function supportsRechartsSpec({ spec }: { spec: ChartSpec }, _options: Record<string, never> = {}): boolean {
  if (hasUnsupportedRechartsShape({ spec }) || rechartsCellProblem({ spec }) !== undefined) return false;
  const values = spec.data.flatMap(row => spec.series.map(({ key }) => chartColumnValue({ spec, key, value: row[key] }))).filter((value): value is number => value !== null);
  if (values.length === 0) return false;
  // A pie needs actual non-negative shares; the host table preserves data it cannot draw.
  return spec.kind !== 'pie' || (values.every(value => value >= 0) && values.some(value => value > 0));
}

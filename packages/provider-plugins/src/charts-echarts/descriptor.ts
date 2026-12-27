/** Headless kinds and admission for the ECharts browser provider (multi-series, axis labels and number formats). */
import { chartColumnValue, chartKindProblem, type ChartSpec, type ChartValue } from '@jini-ai/core/contracts/charts';

export const ECHARTS_PROVIDER_ID = 'plugin.echarts';
export const ECHARTS_KINDS = ['bar', 'line', 'area', 'pie', 'donut', 'scatter', 'stacked-bar', 'funnel', 'heatmap', 'combo'] as const;
export type EChartsKind = typeof ECHARTS_KINDS[number];
type ChartFormat = NonNullable<ChartSpec['format']>;

export function isEChartsKind(input: { kind: string }, _options: Record<string, never> = {}): input is { kind: EChartsKind } {
  return ECHARTS_KINDS.some((candidate) => candidate === input.kind);
}

/** Part-to-whole kinds draw concentric series of slices; every other kind draws series on x/y axes.
 * (`funnel` and `heatmap` have their own options, checked before this split.) */
export function isPartToWhole({ kind }: { kind: string }, _options: Record<string, never> = {}): boolean {
  return kind === 'pie' || kind === 'donut';
}

export const isFiniteNumber = (input: { value: ChartValue | undefined }, _optional: Record<string, never> = {}): input is { value: number } => {
  const { value } = input;
  return typeof value === 'number' && Number.isFinite(value);
};

/** Intl throws a RangeError for a malformed locale tag; refuse it here rather than fail at render time. */
function formatSupported(format: ChartFormat | undefined): boolean {
  if (format?.locale === undefined) return true;
  try { new Intl.NumberFormat(format.locale); return true; } catch { return false; }
}

function formatsSupported(spec: ChartSpec): boolean {
  return [spec.format, spec.axes?.x?.format, spec.axes?.y?.format, spec.axes?.y2?.format].every(formatSupported);
}

/** Every ring needs non-negative numbers and a positive total: an all-zero ring has no shares to draw.
 * ChartSpec shares category rows across series. Keep the legacy refusal for a missing share unless
 * that column declares how to draw missing data.
 * @complexity O(rows × series) time, O(rows) transient space; no I/O or mutation.
 */
function partToWholeSupported({ spec }: { spec: ChartSpec }, _options: Record<string, never> = {}): boolean {
  return spec.series.every(({ key }) => {
    const values = spec.data.map((row) => chartColumnValue({ spec, key, value: row[key] }));
    return values.every((value) => {
      const candidate = { value };
      if (value === null && spec.columns?.[key]?.missing === 'gap') return true;
      return isFiniteNumber(candidate) && candidate.value >= 0;
    }) && values.some((value) => typeof value === 'number' && value > 0);
  });
}

/** Axis series may leave gaps (null), but every value is a finite number or null and at least one is drawn.
 * Scatter reads `categoryKey` as the numeric x of every point. */
function axisSupported(spec: ChartSpec): boolean {
  const keys = spec.series.map(({ key }) => key);
  const values = spec.data.flatMap((row) => keys.map((key) => chartColumnValue({ spec, key, value: row[key] }) ?? null));
  if (!values.every((value) => value === null || isFiniteNumber({ value })) || !values.some((value) => value !== null)) return false;
  return spec.kind !== 'scatter' || spec.data.every((row) => isFiniteNumber({ value: chartColumnValue({ spec, key: spec.categoryKey!, value: row[spec.categoryKey!] }) }));
}

const EXTRA_KINDS: readonly string[] = ['funnel', 'heatmap', 'combo'];

/** Why a funnel, heatmap or combo spec is refused, for the error the host reports; other kinds have
 * no detailed reason.
 * @complexity O(rows × series) time.
 */
export function echartsSpecProblem({ spec }: { spec: ChartSpec }, _options: Record<string, never> = {}): string | undefined {
  if (!EXTRA_KINDS.includes(spec.kind)) return undefined;
  return chartKindProblem({ spec }) ?? (formatsSupported(spec) ? undefined : 'a format locale is not a valid language tag');
}

/** Do not claim specifications this artifact would render incompletely; the host then tries the next
 * provider and finally the core data table. Pie and donut ignore `axes` (they have none to label).
 * @complexity O(rows × series) time, O(rows × series) transient space.
 */
export function supportsEChartsSpec({ spec }: { spec: ChartSpec }, _options: Record<string, never> = {}): boolean {
  if (!isEChartsKind({ kind: spec.kind }) || !spec.categoryKey || spec.series.length === 0 || spec.data.length === 0) return false;
  if (!formatsSupported(spec)) return false;
  if (EXTRA_KINDS.includes(spec.kind)) return chartKindProblem({ spec }) === undefined;
  return isPartToWhole({ kind: spec.kind }) ? partToWholeSupported({ spec }) : axisSupported(spec);
}

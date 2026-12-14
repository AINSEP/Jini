import { CHART_SERIES_COLORS } from './chart-tokens.js';

/** Number display options from `ChartSpec.format` / `axes.y.format`; both fields are optional. */
export interface ChartNumberFormat {
  readonly locale?: string | undefined;
  readonly notation?: 'standard' | 'compact' | undefined;
}

/** One plotted series; `key` names its column in every data row. */
export interface CartesianSeries {
  readonly key: string;
  readonly label?: string | undefined;
  readonly color?: string | undefined;
}

export interface CartesianChartProps {
  readonly data: readonly Record<string, unknown>[];
  readonly categoryKey: string;
  /** The first (or only) series; `series` lists all of them when there is more than one. */
  readonly valueKey: string;
  readonly series?: readonly CartesianSeries[] | undefined;
  readonly color?: string | undefined;
  readonly label?: string | undefined;
  readonly title?: string;
  readonly description?: string;
  /** Axis titles from `ChartSpec.axes.{x,y}.label`. */
  readonly xAxisLabel?: string;
  readonly yAxisLabel?: string;
  /** Resolved value format (`axes.y.format ?? format`). */
  readonly format?: ChartNumberFormat;
}

export interface ChartSeries {
  readonly label: string;
  readonly color: string;
  readonly value?: number;
}

/** Provider-local configuration shared by marks, tooltip swatches and the legend. */
export type ChartConfig = Readonly<Record<string, ChartSeries>>;

interface SeriesInput {
  readonly key: string;
  readonly label: string;
  readonly value?: number;
  readonly color?: string | undefined;
}

/**
 * Assign the existing CSS palette to named series without mutating agent data.
 * @param input Series in display order, with stable keys independent of display labels.
 * @param options Optional legacy color override, applied to every series.
 * @returns A config keyed by series identity, including duplicate display labels.
 * @complexity O(n) time and space for n series; no I/O.
 */
export function createChartConfig(
  { series }: { readonly series: readonly SeriesInput[] },
  { color }: { readonly color?: string | undefined } = {},
): ChartConfig {
  return Object.fromEntries(series.map((entry, index) => [entry.key, {
    label: entry.label,
    color: entry.color ?? color ?? CHART_SERIES_COLORS[index % CHART_SERIES_COLORS.length]!,
    ...(entry.value === undefined ? {} : { value: entry.value }),
  }]));
}

/**
 * Format chart numbers with Intl; preserve categorical strings without numeric coercion.
 * @param input The value supplied by an axis, tooltip, legend or donut total.
 * @param options Compact notation for ticks/totals, standard notation for exact values.
 * @returns Display text, or an empty string for a missing value.
 * @complexity O(k) time and space for k characters in the formatted value; no I/O.
 */
export function formatChartValue(
  { value }: { readonly value: unknown },
  { notation = 'standard', format }: { readonly notation?: 'standard' | 'compact'; readonly format?: ChartNumberFormat | undefined } = {},
): string {
  if (value == null) return '';
  if (typeof value !== 'number') return String(value);
  // A spec-supplied notation wins over the call site's default (compact ticks, standard tooltips).
  const effective = format?.notation ?? notation;
  return new Intl.NumberFormat(format?.locale ?? 'en-US', { notation: effective, maximumFractionDigits: effective === 'compact' ? 1 : 20 }).format(value);
}

/** Recharts callback convention is positional; all formatting delegates to the shared owner. */
export const chartTickFormatter = (value: unknown): string => formatChartValue({ value }, { notation: 'compact' });

/** Tick formatter honouring the spec's format: compact by default, whatever the spec asks otherwise. */
export function createTickFormatter(
  { format }: { readonly format?: ChartNumberFormat | undefined },
  _options: Record<string, never> = {},
): (value: unknown) => string {
  return (value) => formatChartValue({ value }, { notation: 'compact', format });
}

/** The series a cartesian chart plots, in display order: `series`, else the single `valueKey`. */
export function resolveSeries(
  { series, valueKey, label, color }: Pick<CartesianChartProps, 'series' | 'valueKey' | 'label' | 'color'>,
  _options: Record<string, never> = {},
): readonly { readonly key: string; readonly label: string; readonly color?: string | undefined }[] {
  if (!series || series.length === 0) return [{ key: valueKey, label: label ?? valueKey, color }];
  // A legacy single `color` still paints a lone series; with several, each keeps its own or its palette slot.
  return series.map((entry, index) => ({ key: entry.key, label: entry.label ?? entry.key, color: entry.color ?? (index === 0 && series.length === 1 ? color : undefined) }));
}

/**
 * Y-axis tick props for whole counts: integers only, one tick per count up to five, so a chart whose
 * largest count is 1 draws a 0–1 axis, not Recharts' default 0–4 with quarter-height bars (and never
 * 0, 0.8, 1.5…). The span runs from zero because the numeric domain includes 0. Fractional or
 * non-numeric data keeps Recharts' defaults. Owner bugs 2026-11-01 (host commits 6ca90820a, 194095b1a).
 * @param input Rows and the plotted value key.
 * @returns Props spread onto a bar or line `YAxis`.
 * @complexity O(n) time, O(n) space for n rows; no I/O.
 */
export function wholeNumberTicks(
  { data, valueKey }: { readonly data: readonly Record<string, unknown>[]; readonly valueKey: string },
  _options: Record<string, never> = {},
): { readonly allowDecimals: boolean; readonly tickCount?: number } {
  if (!data.every((row) => Number.isInteger(row[valueKey]))) return { allowDecimals: true };
  const values = data.map((row) => Number(row[valueKey]));
  const span = Math.max(0, ...values) - Math.min(0, ...values);
  return { allowDecimals: false, tickCount: Math.min(5, Math.max(2, span + 1)) };
}

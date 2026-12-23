import type { ChartSpec } from '@jini-ai/core/contracts/charts';
import { CHART_SERIES_COLORS, seriesCue, type SeriesCue } from './chart-tokens.js';

/**
 * Number display options from `ChartSpec.format` / `axes.y.format`; both fields are optional.
 * So is every option in them. */
export interface ChartNumberFormat {
  readonly style?: 'percent' | undefined;
  readonly locale?: string | undefined;
  readonly notation?: 'standard' | 'compact' | undefined;
  readonly precision?: number | undefined;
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
  readonly columnSpec?: ChartSpec | undefined;
}

export interface ChartSeries {
  readonly label: string;
  readonly color: string;
  readonly value?: number;
  /** Set once the palette has repeated. */
  readonly cue?: SeriesCue;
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
  return Object.fromEntries(series.map((entry, index) => {
    const cue = seriesCue({ index });
    return [entry.key, {
      label: entry.label,
      color: entry.color ?? color ?? CHART_SERIES_COLORS[index % CHART_SERIES_COLORS.length]!,
      ...(entry.value === undefined ? {} : { value: entry.value }),
      ...(cue ? { cue } : {}),
    }];
  }));
}

/** Compact numbers get one decimal and exact ones as many as they have, unless the spec asks otherwise. */
function fractionDigits({ precision, notation }: { precision: number | undefined; notation: 'standard' | 'compact' }): number {
  return precision ?? (notation === 'compact' ? 1 : 20);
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
  return formatNumber(value, format ?? {}, notation);
}

function formatNumber(
  value: number,
  { locale = 'en-US', style, notation, precision }: ChartNumberFormat,
  defaultNotation: 'standard' | 'compact',
): string {
  if (style === 'percent') {
    return new Intl.NumberFormat(locale, { style, maximumFractionDigits: precision ?? 2 }).format(value);
  }
  // A spec-supplied notation wins over the call site's default (compact ticks, standard tooltips).
  const effective = notation ?? defaultNotation;
  return new Intl.NumberFormat(locale, { notation: effective, maximumFractionDigits: fractionDigits({ precision, notation: effective }) }).format(value);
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
 * @deprecated The charts use `niceYAxis`, which also keeps whole counts whole; kept for its callers' tests.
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

/** Most intervals a value axis may have: at most six tick labels, which stay readable at dock width. */
const MAX_TICK_INTERVALS = 5;

/** Floating-point steps like 0.1 * 3 print as 0.30000000000000004; 12 significant digits are exact for chart data. */
const tidy = (value: number): number => Number(value.toPrecision(12));

/**
 * Value-axis ticks on round steps: the smallest 1, 2 or 5 x 10^n step that covers the data (zero
 * included) in at most five intervals. Recharts' own ticks divide the span evenly, which gave odd steps
 * such as 350 ("1.1K"). Whole-number data never gets a step below 1, so a maximum of 1 draws 0, 1 (not
 * 0, 0.25, 0.5…) — the owner bug of 2026-11-01 (host commits 6ca90820a, 194095b1a).
 * @param input Rows and every plotted value key.
 * @returns `ticks` plus the `domain` they span, to spread onto a `YAxis`; undefined when any value is
 * not a finite number, which leaves Recharts' defaults in charge.
 * @complexity O(rows x keys) time and O(ticks) space; no I/O.
 */
export function niceYAxis(
  { data, valueKeys }: { readonly data: readonly Record<string, unknown>[]; readonly valueKeys: readonly string[] },
  _options: Record<string, never> = {},
): { readonly ticks: number[]; readonly domain: [number, number] } | undefined {
  // A null cell is a gap, so it does not bound the axis.
  const values = data.flatMap((row) => valueKeys.map((key) => row[key])).filter((value) => value !== null);
  if (values.length === 0 || !values.every((value): value is number => typeof value === 'number' && Number.isFinite(value))) return undefined;
  const wholeCounts = values.every((value) => Number.isInteger(value));
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const span = high - low || 1;
  const step = niceStep({ span, wholeCounts });
  const first = Math.floor(low / step + 1e-9);
  const last = Math.ceil(high / step - 1e-9) || 1;
  const ticks = Array.from({ length: last - first + 1 }, (_unused, index) => tidy((first + index) * step));
  return { ticks, domain: [ticks[0]!, ticks.at(-1)!] };
}

/** Smallest 1/2/5 x 10^n step whose intervals over `span` fit `MAX_TICK_INTERVALS`. */
function niceStep({ span, wholeCounts }: { readonly span: number; readonly wholeCounts: boolean }): number {
  const start = Math.floor(Math.log10(span / MAX_TICK_INTERVALS)) - 1;
  for (let exponent = wholeCounts ? Math.max(0, start) : start; ; exponent += 1) {
    for (const mantissa of [1, 2, 5]) {
      const step = mantissa * 10 ** exponent;
      if (Math.ceil(span / step - 1e-9) <= MAX_TICK_INTERVALS) return step;
    }
  }
}

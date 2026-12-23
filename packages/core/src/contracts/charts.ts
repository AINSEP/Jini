/** Element type belongs to the host so the contract needs no DOM library. */
import type { DomainModel } from './model.js';
import type { ResourceHandle, ResourceMountOptions, ResourcePort } from '../provider-entry.js';
export { resourceMethods as chartMethods, resourcePort as chartPort } from '../provider-entry.js';

export type ChartKind = 'bar' | 'line' | 'pie' | (string & {});
export type ChartValue = string | number | boolean | null | ChartValue[] | { [key: string]: ChartValue };

export type ChartColumnMeaning =
  | { readonly kind: 'date' }
  | { readonly kind: 'currency'; readonly code: string }
  | { readonly kind: 'percent'; readonly scale: 'fraction' | 'whole' }
  | { readonly kind: 'number' };

export interface ChartColumn {
  readonly meaning?: ChartColumnMeaning | undefined;
  /** A gap leaves an absent point or bar; zero explicitly supplies a value. */
  readonly missing?: 'gap' | 'zero' | undefined;
}

interface ChartFormat {
  /** Percent displays fractional values such as 0.0312 as 3.12%. */
  style?: 'percent' | undefined;
  locale?: string | undefined;
  notation?: 'standard' | 'compact' | undefined;
  /** Most fraction digits a chart label shows (0 to 20). The data table keeps exact values. */
  precision?: number | undefined;
}
interface ChartAxis { label?: string | undefined; format?: ChartFormat | undefined }

/** Serializable, provider-neutral specification; kind admission belongs to each provider. */
export interface ChartSpec {
  readonly kind: ChartKind;
  data: Record<string, ChartValue>[];
  /** Optional semantics by data key. Undeclared columns retain their legacy behavior. */
  columns?: Record<string, ChartColumn> | undefined;
  categoryKey?: string | undefined;
  series: { key: string; label?: string | undefined; color?: string | undefined }[];
  title?: string | undefined;
  description?: string | undefined;
  axes?: { x?: ChartAxis | undefined; y?: ChartAxis | undefined } | undefined;
  format?: ChartFormat | undefined;
  /** Optional totals row for the data-table view, keyed like `data` rows. Chart providers may ignore it. */
  totals?: Record<string, ChartValue> | undefined;
  provider?: string | undefined;
}

/** The provider model. Existing saved ChartSpec inputs are version 1. */
export interface ChartModel extends DomainModel, ChartSpec {
  readonly schemaVersion: 1;
}

/** CSS token names are common across providers; no library props cross this boundary. */
export interface ChartTheme {
  readonly mode: 'light' | 'dark' | 'auto';
  readonly tokens?: Readonly<Record<string, string>>;
}
export interface ChartRenderInput { readonly spec: ChartSpec; readonly theme: ChartTheme }
/** The shared resource mount options. Its onError reports errors occurring after mount returns (for example a React commit failure). */
export type ChartMountOptions = Partial<ResourceMountOptions>;
export interface ChartInstance extends ResourceHandle<ChartRenderInput> {
  /** Hosts retain the fallback until an asynchronous first render completes. */
  readonly ready?: Promise<void>;
  update(input: ChartRenderInput, options?: Record<string, never>): void | Promise<void>;
  destroy(input?: Record<string, never>, options?: Record<string, never>): void;
}
/** Applies the theme's tokens to the element a provider draws into; the host supplies it at mount. */
export type ChartThemeApplier<E = unknown> = (input: { element: E; theme: ChartTheme }, options?: Record<string, never>) => void;
export interface ChartUpdate extends ChartRenderInput { readonly spec: ChartModel }
export interface ChartMountInput<E> extends ChartUpdate {
  readonly element: E;
  readonly applyTheme: ChartThemeApplier<E>;
}
export interface ChartProvider<E = unknown> extends ResourcePort<ChartMountInput<E>, ChartUpdate> {
  mount(input: ChartMountInput<E>, options: ResourceMountOptions): ChartInstance;
}

/** Legacy host registration, adapted to a lazy provider entry by the UI registry. */
export interface ChartProviderEntry<E = unknown> {
  readonly label?: string;
  readonly default?: boolean;
  readonly id: string;
  readonly kinds: readonly ChartKind[];
  readonly enabled: boolean;
  /** Optional stricter admission, e.g. rejecting multi-series specs until implemented. */
  readonly supports?: (input: { readonly spec: ChartSpec }, options?: Record<string, never>) => boolean;
  load(input: Record<string, never>, options?: Record<string, never>): Promise<ChartProvider<E>>;
}

/** Resolve a declared column safely even when the key names a property on Object.prototype. */
function chartColumn(spec: ChartSpec, key: string): ChartColumn | undefined {
  return spec.columns && Object.hasOwn(spec.columns, key) ? spec.columns[key] : undefined;
}

/** Normalize an opted-in cell for plotting. Dates use epoch milliseconds, including ISO date text. */
export function chartColumnValue({ spec, key, value }: {
  spec: ChartSpec; key: string; value: ChartValue | undefined;
}): ChartValue | undefined {
  const column = chartColumn(spec, key);
  if (!column) return value;
  if (value == null) return column.missing === 'zero' ? 0 : null;
  if (column.meaning?.kind !== 'date') return value;
  return chartDate(value);
}

function chartDate(value: ChartValue): number | null {
  if (typeof value === 'number') return Number.isFinite(new Date(value).getTime()) ? value : null;
  // Restrict text to ISO dates or timestamps with a timezone for deterministic charts.
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T.+(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return null;
  const day = value.slice(0, 10);
  const midnight = new Date(`${day}T00:00:00Z`);
  if (!Number.isFinite(midnight.getTime()) || !midnight.toISOString().startsWith(day)) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

/** Percent series declared on different scales share one value axis, so they are all plotted as
 * fractions: cells and column meaning are rescaled together. Any other spec is returned unchanged. */
export function chartPlotSpec({ spec }: { spec: ChartSpec }): ChartSpec {
  const keys = spec.series.map(({ key }) => key).filter((key) => key !== spec.categoryKey);
  const whole = keys.filter((key) => percentScale(spec, key) === 'whole');
  if (whole.length === 0 || !keys.some((key) => percentScale(spec, key) === 'fraction')) return spec;
  return {
    ...spec,
    data: spec.data.map((row) => ({ ...row, ...Object.fromEntries(whole.flatMap((key) => fractionCell(row, key))) })),
    columns: { ...spec.columns, ...Object.fromEntries(whole.map((key) => [key, fractionColumn(chartColumn(spec, key))])) },
  };
}

function percentScale(spec: ChartSpec, key: string): 'fraction' | 'whole' | undefined {
  const meaning = chartColumn(spec, key)?.meaning;
  return meaning?.kind === 'percent' ? meaning.scale : undefined;
}

function fractionColumn(column: ChartColumn | undefined): ChartColumn {
  return { ...column, meaning: { kind: 'percent', scale: 'fraction' } };
}

/** Only numbers are rescaled; a missing cell keeps its column's missing rule. */
function fractionCell(row: Record<string, ChartValue>, key: string): [string, number][] {
  const value = Object.hasOwn(row, key) ? row[key] : undefined;
  return typeof value === 'number' ? [[key, value / 100]] : [];
}

/** Explicit meaning for a shared value axis only when every series declares the same unit. */
export function chartValueAxisKey({ spec }: { spec: ChartSpec }): string | undefined {
  const first = spec.series[0];
  const meaning = first && chartColumn(spec, first.key)?.meaning;
  if (!first || !meaning) return undefined;
  const unit = columnUnit(meaning);
  return spec.series.every(({ key }) => columnUnit(chartColumn(spec, key)?.meaning) === unit) ? first.key : undefined;
}

function columnUnit(meaning: ChartColumnMeaning | undefined): string | undefined {
  if (meaning?.kind === 'currency') return meaning.code;
  if (meaning?.kind === 'percent') return meaning.scale;
  return meaning?.kind;
}

/** Format explicit column semantics for axes, tooltips, and tables. Undefined leaves presentation
 * to the caller's legacy path. An axis may set its own locale and precision. */
export function formatChartColumn({ spec, key, value }: {
  spec: ChartSpec; key: string; value: ChartValue | undefined;
}): string | undefined {
  const column = chartColumn(spec, key);
  if (!column) return undefined;
  const cell = chartColumnValue({ spec, key, value });
  if (cell == null) return '–';
  if (!column.meaning && value != null) return undefined;
  return formatColumnCell(cell, column.meaning, chartColumnFormat(spec, key));
}

function chartColumnFormat(spec: ChartSpec, key: string): ChartFormat | undefined {
  const axis = key === spec.categoryKey ? spec.axes?.x : spec.axes?.y;
  return axis?.format ?? spec.format;
}

function formatColumnCell(cell: ChartValue, meaning: ChartColumnMeaning | undefined, format: ChartFormat | undefined): string | undefined {
  if (typeof cell !== 'number') return typeof cell === 'string' ? cell : undefined;
  try {
    return formatNumberOrDate(cell, meaning, format);
  } catch {
    // Saved specs may come from external hosts without validation.
    return String(cell);
  }
}

function formatNumberOrDate(value: number, meaning: ChartColumnMeaning | undefined, format: ChartFormat | undefined): string {
  if (meaning?.kind === 'date') {
    return new Intl.DateTimeFormat(format?.locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(value);
  }
  const options = selectNumberOptions(meaning, format);
  const scaled = meaning?.kind === 'percent' && meaning.scale === 'whole' ? value / 100 : value;
  return new Intl.NumberFormat(format?.locale, options).format(scaled);
}

function selectNumberOptions(meaning: ChartColumnMeaning | undefined, format: ChartFormat | undefined): Intl.NumberFormatOptions {
  const { notation, precision, style } = format ?? {};
  const options: Intl.NumberFormatOptions = {
    ...(notation !== undefined ? { notation } : {}),
    ...(precision !== undefined ? { maximumFractionDigits: precision } : {}),
  };
  if (meaning?.kind === 'currency') return { ...options, style: 'currency', currency: meaning.code };
  if ((meaning?.kind ?? style) === 'percent') {
    return { maximumFractionDigits: 2, ...options, style: 'percent' };
  }
  return options;
}

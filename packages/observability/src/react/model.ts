/** @file What the page shows, worked out without React: ranges, tabs, column units, table views and
 * failures. */
import type {
  ObservabilityAddedPanel, ObservabilityAddedTab, ObservabilityCellMark, ObservabilityColumn, ObservabilityPanel,
  ObservabilityScope, ObservabilityTab, ObservabilityTabId, ObservabilityTimeRange,
} from '@jini-ai/core/contracts/observability-module';
import type { TableCell, TableData } from '@jini-ai/core/contracts/table';
import type { Translate } from '@jini-ai/core/text';

export const DEFAULT_RANGES: readonly ObservabilityTimeRange[] = [
  { id: '1h', label: 'Last hour', durationMs: 3_600_000 },
  { id: '24h', label: 'Last 24 hours', durationMs: 86_400_000 },
  { id: '7d', label: 'Last 7 days', durationMs: 604_800_000 },
  { id: '30d', label: 'Last 30 days', durationMs: 2_592_000_000 },
  { id: 'all', label: 'Everything', durationMs: null },
];

/** `since: 0` for everything: a reader given no `since` answers for the last 24 hours only. */
export function scopeOf({ ranges, rangeId, now }: { ranges: readonly ObservabilityTimeRange[]; rangeId: string; now: number }): ObservabilityScope {
  const range = ranges.find(candidate => candidate.id === rangeId) ?? ranges[0] ?? DEFAULT_RANGES[1]!;
  return { rangeId: range.id, since: range.durationMs === null ? 0 : Math.max(0, now - range.durationMs) };
}

/** A tab whose panels are shown one at a time, picked from a second row, or stacked. */
export type PageTab<Node> = ObservabilityTab<Node> & { readonly description?: string };

function insert<T extends { readonly id: string }>(list: readonly T[], item: T, before: string | undefined): T[] {
  const at = before === undefined ? -1 : list.findIndex(entry => entry.id === before);
  return at < 0 ? [...list, item] : [...list.slice(0, at), item, ...list.slice(at)];
}

export interface TabChoices<Node> {
  readonly tabs?: readonly ObservabilityTabId[] | undefined;
  readonly labels?: Readonly<Partial<Record<ObservabilityTabId, string>>> | undefined;
  readonly addedTabs?: readonly ObservabilityAddedTab<Node>[] | undefined;
  readonly addedPanels?: readonly ObservabilityAddedPanel<Node>[] | undefined;
  readonly hiddenPanels?: readonly string[] | undefined;
}

function chosen<Node>(builtIn: readonly PageTab<Node>[], { tabs, labels }: TabChoices<Node>): PageTab<Node>[] {
  const picked = tabs === undefined ? builtIn : tabs.flatMap(id => builtIn.filter(tab => tab.id === id));
  return picked.map(tab => ({ ...tab, label: labels?.[tab.id as ObservabilityTabId] ?? tab.label }));
}

function withPanels<Node>(tab: PageTab<Node>, { addedPanels = [], hiddenPanels = [] }: TabChoices<Node>): PageTab<Node> {
  const panels = addedPanels
    .filter(panel => panel.tab === tab.id)
    .reduce<readonly ObservabilityPanel<Node>[]>((list, panel) => insert(list, panel, panel.before), tab.panels);
  return { ...tab, panels: panels.filter(panel => !hiddenPanels.includes(panel.id)) };
}

/** The tabs to show. One left with no panel is dropped. */
export function resolveTabs<Node>(builtIn: readonly PageTab<Node>[], choices: TabChoices<Node>): readonly PageTab<Node>[] {
  const all = (choices.addedTabs ?? []).reduce<PageTab<Node>[]>((list, tab) => insert(list, tab, tab.before), chosen(builtIn, choices));
  return all.map(tab => withPanels(tab, choices)).filter(tab => tab.panels.length > 0);
}

/** Which tab and second-row panel an address such as `ai/tokens` opens; the first of each when it
 * names none that is there. */
export function openTarget<Node>(tabs: readonly PageTab<Node>[], address: string | undefined) {
  const [tabId = '', panelId] = (address ?? '').split('/');
  const tab = tabs.find(candidate => candidate.id === tabId || candidate.formerIds?.includes(tabId) === true) ?? tabs[0];
  const panel = tab?.panels.find(candidate => candidate.id === panelId) ?? tab?.panels[0];
  return { tab, panel };
}

/** Fewer runs than this say nothing about the slow end. */
export const ENOUGH_SAMPLES = 20;

export interface ColumnScale {
  readonly suffix: string;
  readonly divide: number;
  readonly digits: number;
  /** A shown figure from here up has no decimals. */
  readonly wholeFrom?: number;
  /** A shown figure under this keeps two significant digits instead. */
  readonly fineBelow?: number;
}

const PLAIN: ColumnScale = { suffix: '', divide: 1, digits: 0 };
/** A score such as layout shift is a fraction, mostly under 1: whole numbers would show it as 0. */
const SCORE: ColumnScale = { suffix: '', divide: 1, digits: 2, fineBelow: 0.01 };

function byteScale(largest: number): ColumnScale {
  const scale = { digits: 1, wholeFrom: 100 };
  if (largest >= 1e9) return { ...scale, suffix: 'GB', divide: 1e9 };
  return largest >= 1e6 ? { ...scale, suffix: 'MB', divide: 1e6 } : { ...scale, suffix: 'kB', divide: 1e3 };
}

/** Seconds once the largest figure reaches ten of them, or when every figure is at least one. In
 * seconds a figure under one keeps two digits, so a short time never reads as `0.0`. */
function timeScale(known: readonly number[]): ColumnScale {
  const positive = known.filter(value => value > 0);
  const inSeconds = positive.some(value => value >= 10_000) || (positive.length > 0 && positive.every(value => value >= 1000));
  return inSeconds ? { suffix: 's', divide: 1000, digits: 1, wholeFrom: 100, fineBelow: 1 } : { suffix: 'ms', divide: 1, digits: 0 };
}

/** One unit for a whole column, so figures line up and compare. */
export function columnScale({ unit, values }: { unit: ObservabilityColumn['unit']; values: readonly TableCell[] }): ColumnScale {
  const known = values.filter(value => typeof value === 'number');
  // By size: memory growth is below zero when a process gave memory back.
  const largest = known.reduce((most, value) => Math.max(most, Math.abs(value)), 0);
  if (unit === 'ms') return timeScale(known);
  if (unit === 'bytes') return byteScale(largest);
  if (unit === undefined && !known.every(Number.isInteger)) return SCORE;
  return unit === 'percent' ? { suffix: '%', divide: 1, digits: 1 } : PLAIN;
}

/** One duration in the unit that suits it. `null` stays unknown. */
export function duration(value: number | null | undefined, locale: string | undefined): string | null {
  if (value === null || value === undefined) return null;
  const scale = columnScale({ unit: 'ms', values: [value] });
  return `${formatCell({ value, scale, locale })} ${scale.suffix}`;
}

export function costInUsd(value: number | null | undefined, locale: string | undefined): string | null {
  if (value === null || value === undefined) return null;
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', maximumFractionDigits: 6 }).format(value);
}

export function counted(value: number | null | undefined, locale: string | undefined): string | null {
  return value === null || value === undefined ? null : new Intl.NumberFormat(locale).format(value);
}

/** One scale for each column, shared by the columns of one measure so their figures compare. */
export function columnScales({ columns, rows }: {
  columns: readonly ObservabilityColumn[]; rows: readonly (readonly TableCell[])[];
}): readonly ColumnScale[] {
  const measures = columns.map((column, index) => column.measure ?? index);
  return columns.map((column, index) => columnScale({
    unit: column.unit,
    values: rows.flatMap(row => row.filter((_, other) => measures[other] === measures[index])),
  }));
}

/** `null` stays `null`, so a table can say "not known" instead of `0`. */
export function formatCell({ value, scale, locale }: { value: TableCell; scale: ColumnScale; locale?: string | undefined }): string | null {
  if (value === null || typeof value !== 'number') return value === null ? null : String(value);
  const shown = value / scale.divide;
  return new Intl.NumberFormat(locale, digitsOf(shown, scale)).format(shown);
}

function digitsOf(shown: number, { digits, wholeFrom = Infinity, fineBelow = 0 }: ColumnScale): Intl.NumberFormatOptions {
  const size = Math.abs(shown);
  if (size < fineBelow) return { maximumSignificantDigits: 2 };
  const fraction = size >= wholeFrom ? 0 : digits;
  return { minimumFractionDigits: fraction, maximumFractionDigits: fraction };
}

export function formatTime({ at, locale }: { at: number; locale?: string | undefined }): string {
  return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(at);
}

/** The time alone for today, the date alone otherwise. */
export function formatShortTime({ at, now, locale }: { at: number; now: number; locale?: string | undefined }): string {
  const today = new Date(at).toDateString() === new Date(now).toDateString();
  const parts: Intl.DateTimeFormatOptions = today ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric' };
  return new Intl.DateTimeFormat(locale, parts).format(at);
}

export interface ColumnSpec<Row> extends ObservabilityColumn {
  readonly value: (row: Row) => TableCell;
  /** `failures` is quiet at 0 and set apart above it; `slow` draws a bar against the column's largest. */
  readonly emphasis?: 'failures' | 'slow';
  /** What to order by when the shown text does not order by itself, such as a time. */
  readonly order?: (row: Row) => number;
  /** The rows are ordered by this column, largest first, until the person picks another. */
  readonly sortFirst?: boolean;
  /** Sets a cell apart for what it says, such as a failed state. */
  readonly tone?: (row: Row) => 'warning' | 'problem' | undefined;
  /** Why the cell has no figure, when it has none for a reason worth saying. */
  readonly muted?: (row: Row) => string | undefined;
  /** A shorter text for a narrow screen. */
  readonly short?: (row: Row) => string;
  /** The recorded text behind a reworded one, for its `title`. */
  readonly raw?: (row: Row) => string;
}

export interface Sort {
  readonly column: number;
  readonly descending: boolean;
}

function isNumeric<Row>(spec: ColumnSpec<Row> | undefined): boolean {
  return spec?.order !== undefined || spec?.unit !== undefined;
}

export function firstSort<Row>(specs: readonly ColumnSpec<Row>[]): Sort | undefined {
  const column = specs.findIndex(spec => spec.sortFirst === true);
  return column < 0 ? undefined : { column, descending: true };
}

/** A second click turns the order round. A new column starts with the largest first, or A to Z when
 * it holds text. */
export function nextSort<Row>(current: Sort | undefined, column: number, specs: readonly ColumnSpec<Row>[]): Sort {
  return { column, descending: current?.column === column ? !current.descending : isNumeric(specs[column]) };
}

function compare(a: TableCell, b: TableCell): number {
  return typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b));
}

/** Unknown and "too few" go last whichever way the column is ordered. */
function ordered(a: TableCell, b: TableCell, { numeric, descending }: { numeric: boolean; descending: boolean }): number {
  const missing = (value: TableCell) => value === null || (numeric && typeof value !== 'number');
  if (missing(a) || missing(b)) return Number(missing(a)) - Number(missing(b));
  return descending ? compare(b, a) : compare(a, b);
}

export function sortRows<Row>(rows: readonly Row[], spec: ColumnSpec<Row> | undefined, descending: boolean): readonly Row[] {
  if (spec === undefined) return rows;
  const key = spec.order ?? spec.value;
  const numeric = isNumeric(spec);
  return [...rows].sort((a, b) => ordered(key(a), key(b), { numeric, descending }));
}

function emphasisMark<Row>(spec: ColumnSpec<Row>, value: TableCell, largest: number): ObservabilityCellMark | undefined {
  if (typeof value !== 'number') return undefined;
  // No failures is said quietly, so that a count above zero is not lost among the zeros.
  if (spec.emphasis === 'failures') return { tone: value > 0 ? 'problem' : 'muted' };
  return spec.emphasis === 'slow' && value > 0 && largest > 0 ? { share: value / largest } : undefined;
}

function markOf<Row>(spec: ColumnSpec<Row>, facts: { row: Row; value: TableCell; largest: number }): ObservabilityCellMark | undefined {
  const mark = ownMark(spec, facts);
  const raw = spec.raw?.(facts.row);
  return raw === undefined || raw === facts.value ? mark : { ...mark, hint: raw };
}

function ownMark<Row>(spec: ColumnSpec<Row>, { row, value, largest }: { row: Row; value: TableCell; largest: number }): ObservabilityCellMark | undefined {
  const reason = spec.muted?.(row);
  if (reason !== undefined) return { tone: 'muted', hint: reason };
  const tone = spec.tone?.(row);
  if (tone !== undefined) return { tone };
  if (spec.short !== undefined) return { short: spec.short(row), hint: String(value) };
  return emphasisMark(spec, value, largest);
}

const blank = (value: TableCell) => value === null || value === '' || value === '\u2014';

/** Leaves out columns that say nothing: every value empty or a dash, with no reason to give for it.
 * `repeated` also leaves out a description that is the same on every row, where the list is a
 * summary. The name, the first column, always stays. */
export function informative<Row>(
  rows: readonly Row[], specs: readonly ColumnSpec<Row>[], { repeated = false }: { repeated?: boolean | undefined } = {},
): readonly ColumnSpec<Row>[] {
  if (rows.length === 0) return specs;
  return specs.filter((spec, column) => {
    if (column === 0) return true;
    const values = rows.map(spec.value);
    if (values.every(blank)) return rows.some(row => spec.muted?.(row) !== undefined);
    const describes = spec.unit === undefined && spec.order === undefined && spec.primary !== true;
    return !(repeated && describes && rows.length > 1 && new Set(values).size === 1);
  });
}

export interface TableView {
  readonly data: TableData;
  readonly columns: readonly ObservabilityColumn[];
  readonly rowKeys?: readonly string[];
  readonly mark: (rowIndex: number, columnIndex: number) => ObservabilityCellMark | undefined;
}

function headingOf<Row>(spec: ColumnSpec<Row>, translate: Translate): ObservabilityColumn {
  const { label, unit, hint, primary, measure, underName, dropOrder } = spec;
  return {
    label: translate(label),
    ...(unit === undefined ? {} : { unit }),
    ...(hint === undefined ? {} : { hint }),
    ...(primary === undefined ? {} : { primary }),
    ...(measure === undefined ? {} : { measure }),
    ...(underName === undefined ? {} : { underName }),
    ...(dropOrder === undefined ? {} : { dropOrder }),
  };
}

/** Rows as the table takes them: headings translated, rows in the chosen order. */
export function tableView<Row>(
  { rows, specs, translate, truncated }: { rows: readonly Row[]; specs: readonly ColumnSpec<Row>[]; translate: Translate; truncated: boolean },
  { sort, rowKey }: { sort?: Sort | undefined; rowKey?: ((row: Row) => string) | undefined } = {},
): TableView {
  const sorted = sortRows(rows, sort === undefined ? undefined : specs[sort.column], sort?.descending ?? true);
  const cells = sorted.map(row => specs.map(spec => spec.value(row)));
  const largest = specs.map((_, column) => cells.reduce((most, row) => Math.max(most, Number(row[column]) || 0), 0));
  return {
    data: { schemaVersion: 1, truncated, rows: cells, columns: specs.map(spec => ({ name: spec.label, type: spec.unit === undefined ? 'string' : 'number' })) },
    columns: specs.map(spec => headingOf(spec, translate)),
    ...(rowKey === undefined ? {} : { rowKeys: sorted.map(rowKey) }),
    mark: (rowIndex, column) => markOf(specs[column]!, { row: sorted[rowIndex]!, value: cells[rowIndex]![column]!, largest: largest[column]! }),
  };
}

export interface ReadFailure {
  readonly message: string;
  readonly code: string;
  readonly errorId?: string;
  /** Set while the read that failed is running again. */
  readonly reading?: boolean;
}

/** A failure in its own words, with the code and id a report needs. `uncoded` is the code of one without its own. */
export function failureOf(error: unknown, uncoded = 'observability_read_failed'): ReadFailure {
  const { code, errorId, requestId } = (error ?? {}) as { code?: unknown; errorId?: unknown; requestId?: unknown };
  const id = errorId ?? requestId;
  return {
    message: error instanceof Error ? error.message : String(error),
    code: typeof code === 'string' && code !== '' ? code : uncoded,
    ...(typeof id === 'string' && id !== '' ? { errorId: id } : {}),
  };
}

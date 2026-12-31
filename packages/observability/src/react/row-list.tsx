/** @file What the module's own panels share: one read shown as a table, and its failure. */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ObservabilityPanelContext, ObservabilityRows } from '@jini-ai/core/contracts/observability-module';
import type { ColumnContext } from './columns.js';
import { firstSort, informative, nextSort, tableView, type ColumnSpec, type ReadFailure, type Sort } from './model.js';
import type { ReadState } from './use-read.js';

export type Context = ObservabilityPanelContext<ReactNode>;

/** When the block goes while its Retry has the focus, the focus moves to what stays around it, or it
 * would drop to the top of the page. */
function useFocusLeftBehind() {
  const block = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const failure = block.current!;
    const pressed = button.current!;
    // Runs while the block is still in the page.
    return () => {
      const stays = (failure.closest('.jini-obs-card-failed') ?? failure).parentElement;
      if (stays === null || pressed.ownerDocument.activeElement !== pressed) return;
      if (!stays.hasAttribute('tabindex')) stays.tabIndex = -1;
      stays.focus();
    };
  }, []);
  return { block, button };
}

export function Failure({ failure, retry, translate, retryLabel = 'Retry', useFocusLeftBehindHook = useFocusLeftBehind }: {
  failure: ReadFailure; retry: () => void; translate: (key: string) => string; retryLabel?: string; useFocusLeftBehindHook?: typeof useFocusLeftBehind | undefined;
}) {
  const { block, button } = useFocusLeftBehindHook();
  return (
    <div ref={block} role="alert" className="jini-obs-failure">
      <p>{failure.message}</p>
      <dl>
        <dt>{translate('Error code')}</dt><dd>{failure.code}</dd>
        {failure.errorId === undefined || failure.message.includes(failure.errorId) ? null : <><dt>{translate('Error id')}</dt><dd>{failure.errorId}</dd></>}
      </dl>
      {/* Not `disabled`, which would take the focus away. */}
      <button ref={button} type="button" className="jini-obs-button" aria-disabled={failure.reading}
        onClick={() => { if (!failure.reading) retry(); }}>{translate(failure.reading ? 'Reading…' : retryLabel)}</button>
    </div>
  );
}

export interface ListText {
  readonly caption: string;
  /** When nothing happened in the time range. */
  readonly empty: string;
  readonly recording?: { readonly on: string; readonly off: string };
}

/** One quiet line under a table: whether it was recorded, and whether all of it is here. */
function statusOf({ recording, truncated, pageTimingHistoryOnly }: Omit<ObservabilityRows<unknown>, 'rows'>, translate: (key: string) => string, labels?: ListText['recording']): string {
  const notes = [
    ...(recording === undefined ? [] : [translate(recording ? labels?.on ?? 'Recording is on.' : labels?.off ?? 'Recording is off.')]),
    ...(truncated ? [translate('There are more rows than are shown here.')] : []),
    ...(pageTimingHistoryOnly ? [translate('Some page timing history has no recorded views and is excluded from the view count.')] : []),
  ];
  return notes.join(' ');
}

function isSampled(row: unknown): boolean {
  return typeof row === 'object' && row !== null && 'sampled' in row && row.sampled === true;
}

/** Only readers that cut the sample add coverage text to their rows. */
function withCoverage<Row>(rows: readonly Row[], specs: readonly ColumnSpec<Row>[], translate: (key: string) => string): readonly ColumnSpec<Row>[] {
  if (!rows.some(isSampled)) return specs;
  return [...specs, { label: 'Coverage', underName: true,
    value: row => isSampled(row) ? translate('Based on the newest sample') : '' }];
}

/** An empty screen is one line: the empty text, which also says when recording is off. A table with
 * its own recording wording keeps the note, the only place that says it. */
function footnote(value: ObservabilityRows<unknown>, translate: (key: string) => string, labels: ListText['recording']): string {
  return value.rows.length === 0 && !value.truncated && labels === undefined ? '' : statusOf(value, translate, labels);
}

/** The table's view of the rows. `sort` counts over every column, so that it holds while one is left
 * out; `shownSort` counts over those shown, as the table takes it. */
function viewOf<Row>({ value, specs, sort, rowKey, translate, repeated }: {
  value: ObservabilityRows<Row>; specs: readonly ColumnSpec<Row>[]; sort: Sort | undefined;
  rowKey: ((row: Row) => string) | undefined; translate: (key: string) => string; repeated: boolean | undefined;
}) {
  const all = withCoverage(value.rows, specs, translate);
  const shown = informative(value.rows, all, { repeated });
  const at = sort === undefined ? -1 : shown.indexOf(all[sort.column]!);
  const shownSort = at < 0 ? undefined : { column: at, descending: sort!.descending };
  const view = tableView({ rows: value.rows, specs: shown, translate, truncated: value.truncated }, { sort: shownSort, rowKey });
  /** The column pressed in the table, counted over every column again. */
  const pressed = (column: number) => ({ column: all.indexOf(shown[column]!), all });
  return { view, shownSort, pressed };
}

/** The row the table means by a place in the order it was given them. */
function rowAt<Row>({ rows, rowKeys }: { rows: readonly Row[]; rowKeys: readonly string[] | undefined },
  rowKey: (row: Row) => string, index: number): Row | undefined {
  return rows.find(candidate => rowKey(candidate) === rowKeys![index]);
}

/** The table's extra detail for a row, only when the panel has some and each row has a key. */
function rowDetailProps<Row>(
  held: { rows: readonly Row[]; rowKeys: readonly string[] | undefined },
  { rowKey, rowDetail }: { rowKey: ((row: Row) => string) | undefined; rowDetail: ((row: Row) => ReactNode | undefined) | undefined },
) {
  if (rowDetail === undefined) return {};
  // A panel with extra detail keys its rows, and every key the table holds came from one of them.
  return { rowDetail: (index: number) => rowDetail(rowAt(held, rowKey!, index)!) };
}

/** The table's open handler, only when the host opens rows and each row has a key to find it by. */
function openRowProps<Row>(
  { rows, rowKeys }: { rows: readonly Row[]; rowKeys: readonly string[] | undefined },
  { rowKey, onOpenRow }: { rowKey: ((row: Row) => string) | undefined; onOpenRow: ((row: Row) => void) | undefined },
) {
  if (onOpenRow === undefined || rowKey === undefined) return {};
  return { onOpenRow: (index: number) => {
    const row = rowAt({ rows, rowKeys }, rowKey, index);
    if (row !== undefined) onOpenRow(row);
  } };
}

export function RowList<Row>({ state, specs, rowKey, text, context, onOpenRow, dropRepeated, rowDetail }: {
  state: ReadState<ObservabilityRows<Row>>;
  specs: readonly ColumnSpec<Row>[];
  rowKey?: (row: Row) => string;
  text: ListText;
  context: Context;
  /** Gives every row's name a button. */
  onOpenRow?: (row: Row) => void;
  /** For a summary list: also leave out a description that every row repeats. */
  dropRepeated?: boolean | undefined;
  /** More about one row, shown when it is opened. `undefined` for a row with nothing more. */
  rowDetail?: ((row: Row) => ReactNode | undefined) | undefined;
}) {
  const { translate, Table } = context.slots;
  const [sort, setSort] = useState<Sort | undefined>(() => firstSort(specs));
  const { value, error, loading, retry } = state;
  if (error !== undefined) return <Failure failure={error} retry={retry} translate={translate} />;
  if (value === undefined) return <p role="status" className="jini-obs-empty">{translate('Loading')}</p>;
  const { view, shownSort, pressed } = viewOf({ value, specs, sort, rowKey, translate, repeated: dropRepeated });
  const status = footnote(value, translate, text.recording);
  return (
    <div aria-busy={loading}>
      <Table
        caption={translate(text.caption)}
        data={view.data}
        columns={view.columns}
        {...(view.rowKeys === undefined ? {} : { rowKeys: view.rowKeys })}
        {...openRowProps({ rows: value.rows, rowKeys: view.rowKeys }, { rowKey, onOpenRow })}
        {...rowDetailProps({ rows: value.rows, rowKeys: view.rowKeys }, { rowKey, rowDetail })}
        mark={view.mark}
        emptyText={translate(value.recording === false && text.recording === undefined ? 'Nothing was recorded, because recording is off.' : text.empty)}
        {...(context.locale === undefined ? {} : { locale: context.locale })}
        {...(shownSort === undefined ? {} : { sort: shownSort })}
        onSort={column => {
          const full = pressed(column);
          setSort(current => nextSort(current, full.column, full.all));
        }}
      />
      {status === '' ? null : <p className="jini-obs-status">{status}</p>}
    </div>
  );
}

export const columnContext = ({ slots, locale }: Context, errorTitle?: ColumnContext['errorTitle']): ColumnContext =>
  ({ translate: slots.translate, locale, errorTitle });
const ROWS = 200;

export function timeQuery({ since, until, appVersion, arch, computerFamily }: Context['scope']) {
  return { since, limit: ROWS, ...(until === undefined ? {} : { until }), ...(arch === undefined ? {} : { arch }),
    ...(computerFamily === undefined ? {} : { computerFamily }), ...(appVersion === undefined ? {} : { appVersion }) };
}

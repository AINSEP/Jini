/** @file The parts the page uses when the host lends none of its own. Styled by `styles.css` with the
 * host's `--jini-*` theme. */
import { Fragment, createContext, useContext, useState, type ReactNode } from 'react';
import type {
  ObservabilityCardProps, ObservabilityChartProps, ObservabilityTableProps, ObservabilityUiSlots,
} from '@jini-ai/core/contracts/observability-module';
import type { TableCell } from '@jini-ai/core/contracts/table';
import { columnScales, formatCell, type ColumnScale } from './model.js';

const UNKNOWN = '\u2014';
const identity = (key: string) => key;

/** The host's `translate`, for the words the default table adds itself. A context keeps the default
 * parts one component each, so an open row survives the page rendering again. */
export const TranslateContext = createContext<(key: string) => string>(identity);

/** The page's `locale`, for the default parts that are not passed one. */
export const LocaleContext = createContext<string | undefined>(undefined);

interface Shape extends ObservabilityTableProps {
  readonly translate: (key: string) => string;
  readonly scales: readonly ColumnScale[];
}

const classes = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ') || undefined;

function cellClass({ columns }: Shape, column: number): string | undefined {
  const spec = columns[column]!;
  return classes(spec.unit !== undefined && 'jini-obs-num', spec.primary !== true && column > 0 && 'jini-obs-extra');
}

function Heading({ shape, column }: { shape: Shape; column: number }) {
  const { label, hint, unit } = shape.columns[column]!;
  const { sort, onSort } = shape;
  const suffix = shape.scales[column]!.suffix;
  const active = sort?.column === column ? sort : undefined;
  const text: ReactNode = <>{label}{suffix === '' ? null : <span className="jini-obs-unit"> ({suffix})</span>}</>;
  // Before the text of a number column, so the heading ends where its figures end.
  const arrow = <span aria-hidden="true" className="jini-obs-arrow">{active === undefined ? '' : active.descending ? '\u2193' : '\u2191'}</span>;
  return (
    <th scope="col" className={cellClass(shape, column)} title={hint}
      aria-sort={active === undefined ? undefined : active.descending ? 'descending' : 'ascending'}>
      {onSort === undefined ? text : (
        <button type="button" className="jini-obs-sort" onClick={() => onSort(column)}>
          {unit === undefined ? <>{text}{arrow}</> : <>{arrow}{text}</>}
        </button>
      )}
    </th>
  );
}

function figure(shape: Shape, value: TableCell, column: number): ReactNode {
  const text = formatCell({ value, scale: shape.scales[column]!, locale: shape.locale });
  return text ?? <span title={shape.translate('not known')} aria-label={shape.translate('not known')}>{UNKNOWN}</span>;
}

const toneClass = (tone: string | undefined) => tone !== undefined && `jini-obs-${tone}`;

/** The value, with the short text a narrow screen shows in its place when there is one. */
function content(shape: Shape, { row, column, short }: { row: number; column: number; short?: string | undefined }): ReactNode {
  const full = figure(shape, shape.data.rows[row]![column]!, column);
  return short === undefined ? full : <><span className="jini-obs-wide">{full}</span><span className="jini-obs-narrow">{short}</span></>;
}

function Cell({ shape, row, column }: { shape: Shape; row: number; column: number }) {
  const mark = shape.mark?.(row, column);
  return (
    <td className={classes(cellClass(shape, column), toneClass(mark?.tone))} title={mark?.hint}>
      {mark?.share === undefined ? null
        : <span aria-hidden="true" className="jini-obs-bar" style={{ inlineSize: `${Math.max(0.25, mark.share * 3).toFixed(2)}rem` }} />}
      {content(shape, { row, column, short: mark?.short })}
    </td>
  );
}

function Name({ shape, row, open, onToggle }: { shape: Shape; row: number; open: boolean; onToggle: () => void }) {
  const text = figure(shape, shape.data.rows[row]![0]!, 0);
  const { onOpenRow } = shape;
  return (
    <th scope="row">
      <span className="jini-obs-name">
        {onOpenRow === undefined ? <span>{text}</span>
          : <button type="button" className="jini-obs-link" onClick={() => onOpenRow(row)}>{text}</button>}
        <button type="button" className="jini-obs-more" aria-expanded={open} aria-label={shape.translate('Show all figures')} onClick={onToggle}>
          {open ? '\u2212' : '+'}
        </button>
      </span>
      {shape.columns.map((spec, column) => (spec.underName === true
        ? <span key={spec.label} className={classes('jini-obs-under', toneClass(shape.mark?.(row, column)?.tone))}>{figure(shape, shape.data.rows[row]![column]!, column)}</span>
        : null))}
    </th>
  );
}

/** Whether an opened row lists this column: it is not on the narrow screen, or only in short. */
function inDetail(shape: Shape, { row, column }: { row: number; column: number }): boolean {
  const spec = shape.columns[column]!;
  if (column === 0 || spec.underName === true) return false;
  return spec.primary !== true || shape.mark?.(row, column)?.short !== undefined;
}

function DetailValue({ shape, row, column }: { shape: Shape; row: number; column: number }) {
  const value = shape.data.rows[row]![column]!;
  const mark = shape.mark?.(row, column);
  return (
    <dd className={classes(toneClass(mark?.tone))} title={mark?.hint}>
      {figure(shape, value, column)} {typeof value === 'number' ? shape.scales[column]!.suffix : ''}
    </dd>
  );
}

/** The figures a narrow screen leaves out of an opened row. It spans only the columns still shown
 * there, so it adds none. */
function Detail({ shape, row }: { shape: Shape; row: number }) {
  const shown = shape.columns.filter((spec, column) => column === 0 || spec.primary === true);
  const listed = shape.columns.map((spec, column) => ({ spec, column })).filter(({ column }) => inDetail(shape, { row, column }));
  return (
    <tr className="jini-obs-detail">
      <td colSpan={shown.length}>
        <dl>
          {listed.map(({ spec, column }) => (
            <Fragment key={spec.label}>
              <dt>{spec.label}</dt>
              <DetailValue shape={shape} row={row} column={column} />
            </Fragment>
          ))}
        </dl>
      </td>
    </tr>
  );
}

function DefaultTable(props: ObservabilityTableProps) {
  const translate = useContext(TranslateContext);
  const [opened, setOpened] = useState<string | undefined>(undefined);
  const { data, columns, caption, emptyText } = props;
  const shape: Shape = { ...props, translate, scales: columnScales({ columns, rows: data.rows }) };
  // Without the host's keys, a row is known by what it holds, so a changed row closes.
  const keys = props.rowKeys ?? data.rows.map(cells => JSON.stringify(cells));
  if (data.rows.length === 0) return <p className="jini-obs-empty">{emptyText}</p>;
  return (
    <div className="jini-obs-scroll">
      <table className="jini-obs-table">
        <caption>{caption}</caption>
        <thead><tr>{columns.map((spec, column) => <Heading key={spec.label} shape={shape} column={column} />)}</tr></thead>
        <tbody>
          {data.rows.map((_, row) => {
            const key = keys[row]!;
            const open = opened === key;
            return (
              <Fragment key={row}>
                <tr>
                  <Name shape={shape} row={row} open={open} onToggle={() => setOpened(open ? undefined : key)} />
                  {columns.slice(1).map((spec, index) => <Cell key={spec.label} shape={shape} row={row} column={index + 1} />)}
                </tr>
                {open ? <Detail shape={shape} row={row} /> : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function DefaultCard({ title, figure: shown, note, tone = 'neutral', children }: ObservabilityCardProps<ReactNode>) {
  const locale = useContext(LocaleContext);
  const value = shown?.value;
  return (
    <section className={`jini-obs-card jini-obs-card--${tone}`}>
      <h3>{title}</h3>
      {shown === undefined ? null : <p className="jini-obs-figure">{typeof value === 'number' ? new Intl.NumberFormat(locale).format(value) : value ?? UNKNOWN}</p>}
      {note === undefined ? null : <p className="jini-obs-note">{note}</p>}
      {children}
    </section>
  );
}

/** The package has no chart library, so without the host's own chart the numbers are listed. */
function DefaultChart({ spec, emptyText }: ObservabilityChartProps) {
  if (spec.data.length === 0) return <p className="jini-obs-empty">{emptyText}</p>;
  const keys = [...(spec.categoryKey === undefined ? [] : [{ key: spec.categoryKey, label: undefined }]), ...spec.series];
  return (
    <div className="jini-obs-scroll">
      <table className="jini-obs-table">
        {spec.title === undefined ? null : <caption>{spec.title}</caption>}
        <thead><tr>{keys.map(({ key, label }) => <th key={key} scope="col" className={typeof spec.data[0]![key] === 'number' ? 'jini-obs-num' : undefined}>{label ?? key}</th>)}</tr></thead>
        <tbody>
          {spec.data.map((row, index) => <tr key={index}>{keys.map(({ key }) => <td key={key} className={typeof row[key] === 'number' ? 'jini-obs-num' : undefined}>{String(row[key] ?? UNKNOWN)}</td>)}</tr>)}
        </tbody>
      </table>
    </div>
  );
}

/** The host's parts over the defaults. */
export function pageSlots(given: Partial<ObservabilityUiSlots<ReactNode>> = {}): ObservabilityUiSlots<ReactNode> {
  return {
    translate: given.translate ?? identity,
    Table: given.Table ?? DefaultTable,
    Card: given.Card ?? DefaultCard,
    Chart: given.Chart ?? DefaultChart,
    ...(given.confirm === undefined ? {} : { confirm: given.confirm }),
  };
}

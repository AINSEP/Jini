/** @file The parts the page uses when the host lends none of its own. Styled by `styles.css` with the
 * host's `--jini-*` theme. */
import { Fragment, createContext, useContext, useState, type ReactNode } from 'react';
import type {
  ObservabilityCardProps, ObservabilityChartProps, ObservabilityTableProps, ObservabilityUiSlots,
} from '@jini-ai/core/contracts/observability-module';
import type { TableCell } from '@jini-ai/core/contracts/table';
import { columnScale, formatCell, type ColumnScale } from './model.js';

const UNKNOWN = '\u2014';
const identity = (key: string) => key;

/** The host's `translate`, for the words the default table adds itself. A context keeps the default
 * parts one component each, so an open row survives the page rendering again. */
export const TranslateContext = createContext<(key: string) => string>(identity);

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
  const { label, hint } = shape.columns[column]!;
  const { sort, onSort } = shape;
  const suffix = shape.scales[column]!.suffix;
  const active = sort?.column === column ? sort : undefined;
  const text: ReactNode = <>{label}{suffix === '' ? null : <span className="jini-obs-unit"> ({suffix})</span>}</>;
  return (
    <th scope="col" className={cellClass(shape, column)} title={hint}
      aria-sort={active === undefined ? undefined : active.descending ? 'descending' : 'ascending'}>
      {onSort === undefined ? text : (
        <button type="button" className="jini-obs-sort" onClick={() => onSort(column)}>
          {text}<span aria-hidden="true" className="jini-obs-arrow">{active === undefined ? '' : active.descending ? '\u2193' : '\u2191'}</span>
        </button>
      )}
    </th>
  );
}

function figure(shape: Shape, value: TableCell, column: number): ReactNode {
  const text = formatCell({ value, scale: shape.scales[column]!, locale: shape.locale });
  return text ?? <span title={shape.translate('not known')} aria-label={shape.translate('not known')}>{UNKNOWN}</span>;
}

function Cell({ shape, row, column }: { shape: Shape; row: number; column: number }) {
  const mark = shape.mark?.(row, column);
  return (
    <td className={classes(cellClass(shape, column), mark?.tone && `jini-obs-${mark.tone}`)}>
      {mark?.share === undefined ? null
        : <span aria-hidden="true" className="jini-obs-bar" style={{ inlineSize: `${Math.max(0.25, mark.share * 3).toFixed(2)}rem` }} />}
      {figure(shape, shape.data.rows[row]![column]!, column)}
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
    </th>
  );
}

/** The figures a narrow screen leaves out of an opened row. It spans only the columns still shown
 * there, so it adds none. */
function Detail({ shape, row }: { shape: Shape; row: number }) {
  const [shown, hidden] = [true, false].map(kept =>
    shape.columns.map((spec, column) => ({ spec, column })).filter(({ spec, column }) => (column === 0 || spec.primary === true) === kept));
  return (
    <tr className="jini-obs-detail">
      <td colSpan={shown!.length}>
        <dl>
          {hidden!.map(({ spec, column }) => (
            <Fragment key={spec.label}>
              <dt>{spec.label}</dt>
              <dd>{figure(shape, shape.data.rows[row]![column]!, column)} {shape.scales[column]!.suffix}</dd>
            </Fragment>
          ))}
        </dl>
      </td>
    </tr>
  );
}

function DefaultTable(props: ObservabilityTableProps) {
  const translate = useContext(TranslateContext);
  const [opened, setOpened] = useState<number | undefined>(undefined);
  const { data, columns, caption, emptyText } = props;
  const shape: Shape = { ...props, translate, scales: columns.map((spec, column) => columnScale({ unit: spec.unit, values: data.rows.map(row => row[column]!) })) };
  if (data.rows.length === 0) return <p className="jini-obs-empty">{emptyText}</p>;
  return (
    <div className="jini-obs-scroll">
      <table className="jini-obs-table">
        <caption>{caption}</caption>
        <thead><tr>{columns.map((spec, column) => <Heading key={spec.label} shape={shape} column={column} />)}</tr></thead>
        <tbody>
          {data.rows.map((_, row) => (
            <Fragment key={row}>
              <tr>
                <Name shape={shape} row={row} open={opened === row} onToggle={() => setOpened(opened === row ? undefined : row)} />
                {columns.slice(1).map((spec, index) => <Cell key={spec.label} shape={shape} row={row} column={index + 1} />)}
              </tr>
              {opened === row ? <Detail shape={shape} row={row} /> : null}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DefaultCard({ title, figure: shown, note, tone = 'neutral', children }: ObservabilityCardProps<ReactNode>) {
  return (
    <section className={`jini-obs-card jini-obs-card--${tone}`}>
      <h3>{title}</h3>
      {shown === undefined ? null : <p className="jini-obs-figure">{shown.value ?? UNKNOWN}</p>}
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
        <thead><tr>{keys.map(({ key, label }) => <th key={key} scope="col">{label ?? key}</th>)}</tr></thead>
        <tbody>
          {spec.data.map((row, index) => <tr key={index}>{keys.map(({ key }) => <td key={key}>{String(row[key] ?? UNKNOWN)}</td>)}</tr>)}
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

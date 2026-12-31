/** @file The parts the page uses when the host lends none of its own. Styled by `styles.css` with the
 * host's `--jini-*` theme. */
import { Fragment, createContext, useContext, useState, type ReactNode } from 'react';
import type {
  ObservabilityCardProps, ObservabilityChartProps, ObservabilityFigure, ObservabilityTableProps, ObservabilityUiSlots,
} from '@jini-ai/core/contracts/observability-module';
import type { TableCell } from '@jini-ai/core/contracts/table';
import { LineChart, FigureTable } from './chart.js';
import { columnScale, columnScales, formatCell, type ColumnScale } from './model.js';
import { useFit } from './use-fit.js';

const UNKNOWN = '\u2014';
const identity = (key: string) => key;

/** The host's `translate`, for the words the default table adds itself. A context keeps the default
 * parts one component each, so an open row survives the page rendering again. */
export const TranslateContext = createContext<(key: string) => string>(identity);

/** The page's `locale`, for the default parts that are not passed one. */
export const LocaleContext = createContext<string | undefined>(undefined);

/** Set where a row's name can be any length, such as an error's message: it is cut to one line by
 * the stylesheet, and `title` still gives all of it. A context, so that the table contract a host
 * implements does not change. */
export const OneLineNames = createContext(false);

type TableProps = ObservabilityTableProps<ReactNode>;

interface Shape extends TableProps {
  readonly translate: (key: string) => string;
  readonly scales: readonly ColumnScale[];
  /** Columns with a `dropOrder` up to this are in the opened row, so that the table fits. */
  readonly level: number;
}

const classes = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ') || undefined;

const dropped = ({ columns, level }: Shape, column: number) => (columns[column]!.dropOrder ?? Infinity) <= level;

/** The columns that have a place of their own at this width, by number. */
const placed = (shape: Shape) => shape.columns.map((_, column) => column).filter(column => !dropped(shape, column));

function cellClass({ columns }: Shape, column: number): string | undefined {
  const spec = columns[column]!;
  return classes(spec.unit !== undefined && 'jini-obs-num', spec.primary !== true && column > 0 && 'jini-obs-extra');
}

function ariaSort(active: { descending: boolean } | undefined): 'ascending' | 'descending' | undefined {
  if (active === undefined) return undefined;
  return active.descending ? 'descending' : 'ascending';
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
      aria-sort={ariaSort(active)}>
      {onSort === undefined ? text : (
        <button type="button" className="jini-obs-sort" onClick={() => onSort(column)}>
          {unit === undefined ? <>{text}{arrow}</> : <>{arrow}{text}</>}
        </button>
      )}
    </th>
  );
}

/** `why` says why there is no figure, in place of "not known". */
function figure(shape: Shape, value: TableCell, column: number, why?: string): ReactNode {
  const text = formatCell({ value, scale: shape.scales[column]!, locale: shape.locale });
  const unknown = why ?? shape.translate('not known');
  return text ?? <span title={unknown} aria-label={unknown}>{UNKNOWN}</span>;
}

const toneClass = (tone: string | undefined) => tone !== undefined && `jini-obs-${tone}`;

/** A number that says something went wrong carries an icon too, so that colour is not the only sign. */
export function Flag({ value, tone, translate }: { value: unknown; tone: string | undefined; translate: (key: string) => string }) {
  if (tone !== 'problem' || typeof value !== 'number') return null;
  return <span role="img" aria-label={translate('Needs attention')} className="jini-obs-flag">{'\u26A0\uFE0E'}</span>;
}

/** The value, with the short text a narrow screen shows in its place when there is one. */
function content(shape: Shape, { row, column, short, why }: {
  row: number; column: number; short?: string | undefined; why?: string | undefined;
}): ReactNode {
  const full = figure(shape, shape.data.rows[row]![column]!, column, why);
  return short === undefined ? full : <><span className="jini-obs-wide">{full}</span><span className="jini-obs-narrow">{short}</span></>;
}

function Cell({ shape, row, column }: { shape: Shape; row: number; column: number }) {
  const mark = shape.mark?.(row, column);
  return (
    <td className={classes(cellClass(shape, column), toneClass(mark?.tone))} title={mark?.hint}>
      {mark?.share === undefined ? null
        : <span aria-hidden="true" title={shape.translate('Compared with the largest in this column')} className="jini-obs-bar" style={{ inlineSize: `${Math.max(0.25, mark.share * 3).toFixed(2)}rem` }} />}
      <Flag value={shape.data.rows[row]![column]} tone={mark?.tone} translate={shape.translate} />
      {content(shape, { row, column, short: mark?.short, why: mark?.tone === 'muted' ? mark.hint : undefined })}
    </td>
  );
}

/** The recorded id of a reworded name comes first; else a cut name is given whole. */
function nameTitle(shape: Shape, row: number, oneLine: boolean): string | undefined {
  return shape.mark?.(row, 0)?.hint ?? (oneLine ? String(shape.data.rows[row]![0] ?? '') || undefined : undefined);
}

function Name({ shape, row, open, onToggle, opens }: {
  shape: Shape; row: number; open: boolean; onToggle: () => void; opens: Opens;
}) {
  const text = figure(shape, shape.data.rows[row]![0]!, 0);
  const { onOpenRow } = shape;
  const oneLine = useContext(OneLineNames);
  const whole = nameTitle(shape, row, oneLine);
  return (
    <th scope="row" className={classes(oneLine && 'jini-obs-long')}>
      <span className="jini-obs-name">
        {onOpenRow === undefined ? <span className={classes(oneLine && 'jini-obs-one-line')} title={whole}>{text}</span>
          : <button type="button" className={classes('jini-obs-link', oneLine && 'jini-obs-one-line')} title={whole} onClick={() => onOpenRow(row)}>{text}</button>}
        {opens === undefined ? null : (
          <button type="button" className={`jini-obs-more jini-obs-more--${opens}`} aria-expanded={open} aria-label={shape.translate('Show all figures')} onClick={onToggle}>
            {open ? '\u2212' : '+'}
          </button>
        )}
      </span>
      {shape.columns.map((spec, column) => (spec.underName === true
        ? <span key={spec.label} className={classes('jini-obs-under', dropped(shape, column) && 'jini-obs-under--shown', toneClass(shape.mark?.(row, column)?.tone))}>{figure(shape, shape.data.rows[row]![column]!, column)}</span>
        : null))}
    </th>
  );
}

/** Whether an opened row lists this column: it has no place of its own at this width, or not on a
 * narrow screen, or only in short there. */
function inDetail(shape: Shape, { row, column }: { row: number; column: number }): boolean {
  const spec = shape.columns[column]!;
  if (column === 0 || spec.underName === true) return false;
  return dropped(shape, column) || spec.primary !== true || shape.mark?.(row, column)?.short !== undefined;
}

/** A column that is only off a narrow screen is listed there alone. */
const phoneOnly = (shape: Shape, column: number) => !dropped(shape, column) && 'jini-obs-phone-item';

function DetailValue({ shape, row, column }: { shape: Shape; row: number; column: number }) {
  const value = shape.data.rows[row]![column]!;
  const mark = shape.mark?.(row, column);
  return (
    <dd className={classes(phoneOnly(shape, column), toneClass(mark?.tone))} title={mark?.hint}>
      <Flag value={value} tone={mark?.tone} translate={shape.translate} />
      {figure(shape, value, column)} {typeof value === 'number' ? shape.scales[column]!.suffix : ''}
    </dd>
  );
}

/** Where opening a row shows something: at every width, where a column is put away, on a narrow
 * screen alone, or nowhere. */
type Opens = 'always' | 'fitted' | 'phone' | undefined;

const listedFor = (shape: Shape, row: number) => shape.columns.map((spec, column) => ({ spec, column }))
  .filter(({ column }) => inDetail(shape, { row, column }));

type Listed = ReturnType<typeof listedFor>;

function figuresOpen(shape: Shape, listed: Listed): Opens {
  if (listed.some(({ column }) => dropped(shape, column))) return 'fitted';
  return listed.length > 0 ? 'phone' : undefined;
}

/** The figures the table has no column for, under the row they belong to. */
function Figures({ shape, row, listed }: { shape: Shape; row: number; listed: Listed }) {
  // The cell spans only the columns a narrow screen keeps, so it adds none there; an empty cell
  // that hides with each other column fills the rest of a wider table.
  const kept = placed(shape).filter(column => column === 0 || shape.columns[column]!.primary === true);
  const rest = placed(shape).filter(column => !kept.includes(column));
  return (
    <tr className={`jini-obs-detail jini-obs-detail--${figuresOpen(shape, listed)}`}>
      <td colSpan={kept.length}>
        <dl>
          {listed.map(({ spec, column }) => (
            <Fragment key={spec.label}>
              <dt className={classes(phoneOnly(shape, column))}>{spec.label}</dt>
              <DetailValue shape={shape} row={row} column={column} />
            </Fragment>
          ))}
        </dl>
      </td>
      {rest.map(column => <td key={column} aria-hidden="true" className="jini-obs-extra" />)}
    </tr>
  );
}

function Row({ shape, row, open, onToggle }: { shape: Shape; row: number; open: boolean; onToggle: () => void }) {
  const listed = listedFor(shape, row);
  const more = shape.rowDetail?.(row) ?? undefined;
  const shown = placed(shape);
  return (
    <>
      <tr>
        <Name shape={shape} row={row} open={open} onToggle={onToggle} opens={more === undefined ? figuresOpen(shape, listed) : 'always'} />
        {shown.slice(1).map(column => <Cell key={shape.columns[column]!.label} shape={shape} row={row} column={column} />)}
      </tr>
      {open && listed.length > 0 ? <Figures shape={shape} row={row} listed={listed} /> : null}
      {open && more !== undefined ? (
        <tr className="jini-obs-detail jini-obs-detail--always"><td colSpan={shown.length}>{more}</td></tr>
      ) : null}
    </>
  );
}

function DefaultTable(props: TableProps & { useFitHook?: typeof useFit | undefined }) {
  const { useFitHook = useFit } = props;
  const translate = useContext(TranslateContext);
  const [opened, setOpened] = useState<string | undefined>(undefined);
  const { data, columns, caption, emptyText } = props;
  const { box, level } = useFitHook(Math.max(0, ...columns.map(spec => spec.dropOrder ?? 0)));
  const shape: Shape = { ...props, translate, level, scales: columnScales({ columns, rows: data.rows }) };
  // Without the host's keys, a row is known by what it holds, so a changed row closes.
  const keys = props.rowKeys ?? data.rows.map(cells => JSON.stringify(cells));
  if (data.rows.length === 0) return <p className="jini-obs-empty">{emptyText}</p>;
  return (
    <div ref={box} className="jini-obs-scroll">
      <table className={classes('jini-obs-table', level > 0 && 'jini-obs-fitted')}>
        <caption>{caption}</caption>
        <thead><tr>{placed(shape).map(column => <Heading key={columns[column]!.label} shape={shape} column={column} />)}</tr></thead>
        <tbody>
          {data.rows.map((_, row) => {
            const key = keys[row]!;
            const open = opened === key;
            return <Row key={row} shape={shape} row={row} open={open} onToggle={() => setOpened(open ? undefined : key)} />;
          })}
        </tbody>
      </table>
    </div>
  );
}

/** A card's number in the unit and grouping a table cell of the same column would use. */
function figureText({ value = null, unit }: ObservabilityFigure, locale: string | undefined): string {
  const scale = columnScale({ unit, values: [value] });
  const text = formatCell({ value, scale, locale });
  if (text === null) return UNKNOWN;
  return typeof value === 'number' && scale.suffix !== '' ? `${text} ${scale.suffix}` : text;
}

function DefaultCard({ title, figure: shown, note, tone = 'neutral', children }: ObservabilityCardProps<ReactNode>) {
  const locale = useContext(LocaleContext);
  const translate = useContext(TranslateContext);
  const value = shown?.value ?? null;
  return (
    <section className={`jini-obs-card jini-obs-card--${tone}`}>
      <h3>{title}</h3>
      {shown === undefined ? null : <p className={classes('jini-obs-figure', value === 0 && 'jini-obs-figure--zero')}>
        <Flag value={value} tone={tone} translate={translate} />{figureText(shown, locale)}
      </p>}
      {note === undefined ? null : <p className="jini-obs-note">{note}</p>}
      {children}
    </section>
  );
}

/** The package has no chart library: a line chart is drawn as plain SVG, and any other kind is
 * listed, when the host lends no chart of its own. */
function DefaultChart({ spec, emptyText }: ObservabilityChartProps) {
  const translate = useContext(TranslateContext);
  const locale = useContext(LocaleContext);
  if (spec.data.length === 0) return <p className="jini-obs-empty">{emptyText}</p>;
  if (spec.kind !== 'line') return <FigureTable spec={spec} />;
  return <LineChart spec={spec} translate={translate} locale={locale} />;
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

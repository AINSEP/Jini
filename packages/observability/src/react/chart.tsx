/** @file The default line chart: plain SVG in the theme's colours, with the figures kept in a closed
 * list for whoever cannot read a line. */
import type { ChartSpec, ChartValue } from '@jini-ai/core/contracts/charts';

const UNKNOWN = '\u2014';
/** Height of a name beside the plot, in percent of the plot's height. */
const NAME_GAP = 13;
/** Line styles that repeat after this many series, set in `styles.css`. */
const STYLES = 4;

const numeric = (value: ChartValue | undefined) => (typeof value === 'number' ? value : undefined);
const seriesClass = (index: number) => `jini-obs-series-${index % STYLES}`;

export function FigureTable({ spec }: { spec: ChartSpec }) {
  const keys = [...(spec.categoryKey === undefined ? [] : [{ key: spec.categoryKey, label: undefined }]), ...spec.series];
  const align = (value: ChartValue | undefined) => (typeof value === 'number' ? 'jini-obs-num' : undefined);
  return (
    <div className="jini-obs-scroll">
      <table className="jini-obs-table">
        {spec.title === undefined ? null : <caption>{spec.title}</caption>}
        <thead><tr>{keys.map(({ key, label }) => <th key={key} scope="col" className={align(spec.data[0]![key])}>{label ?? key}</th>)}</tr></thead>
        <tbody>
          {spec.data.map((row, index) => <tr key={index}>{keys.map(({ key }) => <td key={key} className={align(row[key])}>{String(row[key] ?? UNKNOWN)}</td>)}</tr>)}
        </tbody>
      </table>
    </div>
  );
}

/** One path through the known points. A gap starts it again, and a lone point shows as a dot. */
function linePath(values: readonly (number | undefined)[], place: (value: number, index: number) => string): string {
  return values.map((value, index) => {
    if (value === undefined) return '';
    const joined = values[index - 1] !== undefined;
    const alone = !joined && values[index + 1] === undefined;
    return `${joined ? 'L' : 'M'}${place(value, index)}${alone ? 'h0' : ''}`;
  }).join('');
}

/** A dot for each point with a gap on both sides, such as a single reading. */
function loneDots(values: readonly (number | undefined)[], place: (value: number, index: number) => string): string {
  return values.map((value, index) => {
    if (value === undefined || values[index - 1] !== undefined || values[index + 1] !== undefined) return '';
    return `M${place(value, index)}h0`;
  }).join('');
}

/** Where each name goes: beside where its line ends, moved apart so that no two overlap. */
function namePlaces(ends: readonly number[]): readonly number[] {
  const order = ends.map((_, index) => index).sort((a, b) => ends[a]! - ends[b]!);
  const places = [...ends];
  let floor = 0;
  for (const index of order) {
    places[index] = Math.max(ends[index]!, floor);
    floor = places[index]! + NAME_GAP;
  }
  let ceiling = 100;
  for (const index of order.reverse()) {
    places[index] = Math.min(places[index]!, ceiling);
    ceiling = places[index]! - NAME_GAP;
  }
  return places;
}

/** The series that have a figure, and where each figure sits in a 100 by 100 plot. */
function plot({ data, series }: ChartSpec) {
  const lines = series.map(({ key, label }) => ({ name: label ?? key, values: data.map(row => numeric(row[key])) }))
    .filter(line => line.values.some(value => value !== undefined));
  const known = lines.flatMap(line => line.values).filter(value => value !== undefined);
  const low = Math.min(...known);
  const high = Math.max(...known);
  const x = (index: number) => (data.length === 1 ? 50 : (index / (data.length - 1)) * 100);
  const y = (value: number) => (high === low ? 50 : ((high - value) / (high - low)) * 100);
  const places = namePlaces(lines.map(line => y(line.values.findLast(value => value !== undefined)!)));
  return {
    low, high,
    lines: lines.map((line, index) => {
      const place = (value: number, at: number) => `${x(at).toFixed(2)} ${y(value).toFixed(2)}`;
      return { name: line.name, top: places[index]!, path: linePath(line.values, place), dots: loneDots(line.values, place) };
    }),
  };
}

export function LineChart({ spec, translate, locale }: { spec: ChartSpec; translate: (key: string) => string; locale?: string | undefined }) {
  const { lines, low, high } = plot(spec);
  const number = (value: number) => (lines.length === 0 ? UNKNOWN : new Intl.NumberFormat(locale).format(value));
  const times = spec.categoryKey === undefined ? [] : [spec.data[0]![spec.categoryKey], spec.data.at(-1)![spec.categoryKey]];
  return (
    <figure className="jini-obs-chart">
      {spec.title === undefined ? null : <figcaption>{spec.title}</figcaption>}
      <div className="jini-obs-plot">
        <div className="jini-obs-axis"><span>{number(high)}</span><span>{number(low)}</span></div>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={spec.title ?? translate('Chart')}>
          {lines.map((line, index) => <path key={line.name} className={`jini-obs-line ${seriesClass(index)}`} d={line.path} />)}
          {lines.map((line, index) => (line.dots === '' ? null : <path key={line.name} className={`jini-obs-dot ${seriesClass(index)}`} d={line.dots} />))}
        </svg>
        <div className="jini-obs-names">
          {lines.map((line, index) => <span key={line.name} className={seriesClass(index)} style={{ insetBlockStart: `${line.top}%` }}>{line.name}</span>)}
        </div>
        <p className="jini-obs-times">{times.map((time, index) => <span key={index}>{String(time)}</span>)}</p>
      </div>
      <details>
        <summary>{translate('Show figures')}</summary>
        <FigureTable spec={spec} />
      </details>
    </figure>
  );
}

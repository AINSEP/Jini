/** @file Memory readings, worked out without React: one line per process role, and the chart. */
import type { ResourceSeriesRow } from '@jini-ai/core/contracts/observability-module';
import type { ChartSpec } from '@jini-ai/core/contracts/charts';

export interface MemoryRow {
  readonly role: string;
  readonly rssAverage: number | null;
  readonly rssPeak: number | null;
  readonly heapPeak: number | null;
  /** Percent of one processor core. */
  readonly cpuAverage: number | null;
  readonly cpuPeak: number | null;
}

type Value = (row: ResourceSeriesRow) => number | null;

function peak(rows: readonly ResourceSeriesRow[], value: Value): number | null {
  const known = rows.map(value).filter(entry => entry !== null);
  return known.length === 0 ? null : known.reduce((most, entry) => Math.max(most, entry));
}

/** Weighted by how many readings each point holds, so a quiet point does not count like a busy one. */
function average(rows: readonly ResourceSeriesRow[], value: Value, count = (row: ResourceSeriesRow) => row.samples): number | null {
  const known = rows.filter(row => value(row) !== null);
  const samples = known.reduce((sum, row) => sum + count(row), 0);
  return samples === 0 ? null : known.reduce((sum, row) => sum + value(row)! * count(row), 0) / samples;
}

const percent = (cores: number | null) => (cores === null ? null : cores * 100);

export function memoryByRole(rows: readonly ResourceSeriesRow[]): readonly MemoryRow[] {
  return [...new Set(rows.map(row => row.role))].map(role => {
    const own = rows.filter(row => row.role === role);
    return {
      role,
      rssAverage: average(own, row => row.rssAverage),
      rssPeak: peak(own, row => row.rssMax),
      heapPeak: peak(own, row => row.heapUsedMax),
      cpuAverage: percent(average(own, row => row.cpuCoresAverage, row => row.cpuSamples ?? 0)),
      cpuPeak: percent(peak(own, row => row.cpuCoresMax)),
    };
  });
}

interface SeriesInput {
  readonly rows: readonly ResourceSeriesRow[];
  readonly title: string;
  readonly time: string;
  readonly label: (at: number) => string;
}

/** One figure over time, a line per role. */
function roleChart({ rows, title, time, label }: SeriesInput, { unit, figure }: { unit: string; figure: Value }): ChartSpec {
  const roles = [...new Set(rows.map(row => row.role))];
  const starts = [...new Set(rows.map(row => row.bucketStart))].sort((a, b) => a - b);
  const at = (role: string, start: number) => {
    const row = rows.find(entry => entry.role === role && entry.bucketStart === start);
    return row === undefined ? null : figure(row);
  };
  return {
    kind: 'line',
    title,
    categoryKey: time,
    series: roles.map(role => ({ key: role, label: `${role} (${unit})` })),
    data: starts.map(start => Object.fromEntries([[time, label(start)], ...roles.map(role => [role, at(role, start)])])),
  };
}

/** Peak memory in MB over time. */
export function memoryChart(input: SeriesInput): ChartSpec {
  return roleChart(input, { unit: 'MB', figure: row => (row.rssMax == null ? null : Math.round(row.rssMax / 1e6)) });
}

/** Peak processor use over time, in percent of one core. */
export function processorChart(input: SeriesInput): ChartSpec {
  return roleChart(input, { unit: '%', figure: row => (row.cpuCoresMax == null ? null : Math.round(row.cpuCoresMax * 100)) });
}

/** @file Memory readings, worked out without React: one line per process role, and the chart. */
import type { ResourceSeriesRow } from '@jini-ai/core/contracts/observability-module';
import type { ChartSpec } from '@jini-ai/core/contracts/charts';

export interface MemoryRow {
  readonly role: string;
  readonly rssTypical: number | null;
  readonly rssPeak: number | null;
  readonly heapPeak: number | null;
  /** Percent of one processor core. */
  readonly cpuTypical: number | null;
  readonly cpuPeak: number | null;
}

type Value = (row: ResourceSeriesRow) => number | null;

function peak(rows: readonly ResourceSeriesRow[], value: Value): number | null {
  const known = rows.map(value).filter(entry => entry !== null);
  return known.length === 0 ? null : known.reduce((most, entry) => Math.max(most, entry));
}

/** Weighted by how many readings each point holds, so a quiet point does not count like a busy one. */
function average(rows: readonly ResourceSeriesRow[], value: Value): number | null {
  const known = rows.filter(row => value(row) !== null);
  const samples = known.reduce((sum, row) => sum + row.samples, 0);
  return samples === 0 ? null : known.reduce((sum, row) => sum + value(row)! * row.samples, 0) / samples;
}

const percent = (cores: number | null) => (cores === null ? null : cores * 100);

export function memoryByRole(rows: readonly ResourceSeriesRow[]): readonly MemoryRow[] {
  return [...new Set(rows.map(row => row.role))].map(role => {
    const own = rows.filter(row => row.role === role);
    return {
      role,
      rssTypical: average(own, row => row.rssAverage),
      rssPeak: peak(own, row => row.rssMax),
      heapPeak: peak(own, row => row.heapUsedMax),
      cpuTypical: percent(average(own, row => row.cpuCoresAverage)),
      cpuPeak: percent(peak(own, row => row.cpuCoresMax)),
    };
  });
}

/** Peak memory in MB over time, a line per role. */
export function memoryChart({ rows, title, time, label }: {
  rows: readonly ResourceSeriesRow[]; title: string; time: string; label: (at: number) => string;
}): ChartSpec {
  const roles = [...new Set(rows.map(row => row.role))];
  const starts = [...new Set(rows.map(row => row.bucketStart))].sort((a, b) => a - b);
  const megabytes = (row: ResourceSeriesRow | undefined) => (row?.rssMax == null ? null : Math.round(row.rssMax / 1e6));
  return {
    kind: 'line',
    title,
    categoryKey: time,
    series: roles.map(role => ({ key: role, label: `${role} (MB)` })),
    data: starts.map(start => Object.fromEntries([
      [time, label(start)],
      ...roles.map(role => [role, megabytes(rows.find(row => row.role === role && row.bucketStart === start))]),
    ])),
  };
}

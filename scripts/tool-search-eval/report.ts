/** Plain-text comparison table for the tool-search benchmark. */
import type { EngineReport } from './evaluate.js';
import type { MetricSummary } from './metrics.js';

const COLUMNS: readonly (readonly [string, (m: MetricSummary) => string])[] = [
  ['n', m => String(m.n)],
  ['top1', m => pct(m.top1)],
  ['R@5', m => pct(m.recall5)],
  ['hit@5', m => pct(m.hit5)],
  ['MRR@10', m => dec(m.mrr10)],
  ['wrongSib@1', m => m.withSiblings === 0 ? '-' : `${pct(m.wrongSiblingTop1)} (${m.withSiblings})`],
  ['noMatchFP', m => pct(m.noMatchFalsePositive)],
  ['unsupAnyHit', m => pct(m.unsupportedAnyHit)],
];

function pct(value: number | null): string {
  return value === null ? '-' : `${(value * 100).toFixed(1)}%`;
}

function dec(value: number | null): string {
  return value === null ? '-' : value.toFixed(3);
}

function table(rows: readonly (readonly string[])[]): string {
  const widths = rows[0]?.map((_, col) => Math.max(...rows.map(row => (row[col] ?? '').length))) ?? [];
  return rows.map(row => row.map((cell, col) => cell.padEnd(widths[col] ?? 0)).join('  ').trimEnd()).join('\n');
}

function summaryRows(label: string, groups: Readonly<Record<string, MetricSummary>>, overall: MetricSummary): string[][] {
  return [
    ...Object.entries(groups).map(([name, m]) => [`${label}${name}`, ...COLUMNS.map(([, cell]) => cell(m))]),
    [`${label}ALL`, ...COLUMNS.map(([, cell]) => cell(overall))],
  ];
}

/** One block per engine (per kind, then per app), then a one-line-per-engine leaderboard. */
export function formatReport(reports: readonly EngineReport[], { fpThreshold }: { fpThreshold: number }): string {
  const header = ['group', ...COLUMNS.map(([name]) => name)];
  const blocks = reports.map(report => {
    const builds = Object.entries(report.buildMs).map(([app, ms]) => `${app} ${ms.toFixed(1)}ms`).join(', ');
    const byApp = Object.fromEntries(Object.entries(report.byApp).map(([app, group]) => [app, group.overall]));
    return [
      `== ${report.engine}   build: ${builds}   query p50 ${report.p50LatencyMs.toFixed(2)}ms  p95 ${report.p95LatencyMs.toFixed(2)}ms`,
      table([header, ...summaryRows('kind:', report.byKind, report.overall), ...summaryRows('app:', byApp, report.overall).slice(0, -1)]),
    ].join('\n');
  });
  const board = table([
    ['engine', 'top1', 'R@5', 'MRR@10', 'wrongSib@1', 'noMatchFP', 'p95 ms'],
    ...reports.map(r => [r.engine, pct(r.overall.top1), pct(r.overall.recall5), dec(r.overall.mrr10),
      pct(r.overall.wrongSiblingTop1), pct(r.overall.noMatchFalsePositive), r.p95LatencyMs.toFixed(2)]),
  ]);
  return [...blocks, `== leaderboard (noMatchFP threshold ${fpThreshold})`, board].join('\n\n');
}

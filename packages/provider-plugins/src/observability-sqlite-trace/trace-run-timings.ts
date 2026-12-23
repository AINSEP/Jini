/** @file The `--timings` and `--slowest` modes of the trace CLI. */
import type { TimedTraceSpan, TraceTimingFilter, TraceTimingSort } from '@jini-ai/core/contracts/observability';
import { readSlowestTraces, readTraceTimings } from './timings.js';

export const TIMING_OPTIONS = {
  timings: { type: 'boolean' },
  slowest: { type: 'boolean' },
  since: { type: 'string' },
  until: { type: 'string' },
  kind: { type: 'string', multiple: true },
  name: { type: 'string' },
  limit: { type: 'string' },
  sort: { type: 'string' },
} as const;

export const TIMING_USAGE = 'node trace-run.mjs <trace.sqlite> (--timings [--sort p95] | --slowest) [--since <time> (default 24h ago, 0 = all)] [--until <time>] [--kind <kind>]... [--name <text>] [--limit <n>] [--json]';

export interface TimingArguments {
  timings?: boolean; slowest?: boolean; since?: string; until?: string; kind?: string[]; name?: string; limit?: string; sort?: string;
}

export interface TimingInvocation { path: string; json: boolean; values: TimingArguments }

function time(value: string, flag: string): number {
  const parsed = /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  if (Number.isNaN(parsed)) throw new TypeError(`${flag} must be an ISO-8601 date-time or epoch milliseconds, not '${value}'`);
  return parsed;
}

function filterOf(values: TimingArguments): TraceTimingFilter {
  const { since, until, kind, name, limit } = values;
  return {
    ...(since === undefined ? {} : { since: time(since, '--since') }),
    ...(until === undefined ? {} : { until: time(until, '--until') }),
    ...(kind === undefined ? {} : { kinds: kind }),
    ...(name === undefined ? {} : { nameContains: name }),
    ...(limit === undefined ? {} : { limit: Number(limit) }),
  };
}

// Stored names may contain newlines or terminal control characters.
const clean = (text: string) => text.replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ');
const milliseconds = (value: number | null) => (value === null ? '-' : String(Math.round(value)));

function table(rows: readonly (readonly string[])[]): string {
  const widths = rows[0]!.map((_, column) => Math.max(...rows.map(row => row[column]!.length)));
  return rows.map(row => row.map((cell, column) => cell.padEnd(widths[column]!)).join('  ').trimEnd()).join('\n') + '\n';
}

async function timingsText({ path, values }: TimingInvocation, json: boolean): Promise<string> {
  const sort = values.sort as TraceTimingSort | undefined;
  const report = await readTraceTimings({ path }, { ...filterOf(values), ...(sort === undefined ? {} : { sort }) });
  if (json) return `${JSON.stringify(report, null, 2)}\n`;
  const header = ['kind', 'count', 'failed', 'p50', 'p90', 'p95', 'p99', 'max', 'total', 'name'];
  const rows = report.rows.map(row => [row.kind, String(row.count), String(row.failed),
    ...[row.p50Ms, row.p90Ms, row.p95Ms, row.p99Ms, row.maxMs, row.totalMs].map(milliseconds), clean(row.name)]);
  const notice = report.truncated ? 'More rows exist; raise --limit or narrow the filter.\n' : '';
  return table([header, ...rows]) + notice;
}

const spanLine = (span: TimedTraceSpan) =>
  `${milliseconds(span.durationMs)}ms ${span.kind} ${clean(span.name)}${span.failed ? ' [ERROR]' : ''}`;

async function slowestText({ path, values }: TimingInvocation, json: boolean): Promise<string> {
  const traces = await readSlowestTraces({ path }, filterOf(values));
  if (json) return `${JSON.stringify({ traces }, null, 2)}\n`;
  return traces.map(trace => [`${spanLine(trace.span)} trace ${clean(trace.traceId ?? '-')}`,
    ...trace.children.map(child => `  ${spanLine(child)}`),
    ...(trace.childrenTruncated ? ['  (more children not shown)'] : [])].join('\n') + '\n').join('');
}

/** The whole report as text: both reads are bounded, so it is small enough to build at once. */
export function timingReport(invocation: TimingInvocation): Promise<string> {
  return invocation.values.timings ? timingsText(invocation, invocation.json) : slowestText(invocation, invocation.json);
}

/** Release summaries without error text or individual trace evidence. */
import type {
  ObservabilityQuery, ObservabilityRows, RecordedVersion, VersionBaselineRequest, VersionComparison, VersionComparisonQuery, VersionSnapshot, VersionTiming,
} from '@jini-ai/core/contracts/observability-module';
import type { SqliteTraceDatabase } from './contract.js';
import { makeReadContext, none, page, type ReadContext, type TraceObservabilitySource } from './observability-read-context.js';
import { readErrorGroups } from './observability-reads-errors.js';
import { timingReportInSnapshot, TraceTimingError, windowOf, withTraceFile } from './timings.js';

const GROUP_LIMIT = 500;
const DEFAULT_MIN_COUNT = 20;
const BASELINE_LIMIT = 20;
const BASELINE_BYTES = 256 * 1024;

/** The launches used by a version comparison, collapsed to one row per version without PID probes. */
export function readVersions(context: ReadContext, query: ObservabilityQuery): ObservabilityRows<RecordedVersion> {
  const { limit } = query;
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) invalid('Version limit must be a positive integer.');
  if (!context.hasLaunches) return none();
  const [since, until] = windowOf({ ...query, since: query.since ?? 0 }, () => context.now);
  const rows = context.query(`SELECT app_version FROM launches
    WHERE app_version IS NOT NULL AND started_at <= ? AND coalesce(stopped_at, last_seen_at) >= ?
    GROUP BY app_version ORDER BY max(started_at) DESC, app_version LIMIT ?`, [until, since, limit === undefined ? -1 : limit + 1])
    .map(row => ({ appVersion: String(row.app_version) }));
  return limit === undefined ? { rows, truncated: false } : page(rows, limit);
}

function invalid(message: string): never {
  throw new TraceTimingError('sqlite_trace_invalid_timing_query', message);
}

function releaseLabel(value: string): string {
  // Labels are also durable keys, so a blank label must never select unfiltered history.
  if (typeof value !== 'string' || value.trim() !== value || value.length === 0 || value.length > 128) {
    invalid('Use a release identifier of 1 to 128 characters with no surrounding whitespace.');
  }
  return value;
}

function releaseScope({ releaseKind, since = 0, until }: VersionBaselineRequest, release: string, now: number) {
  const end = until ?? now;
  if (!Number.isSafeInteger(since) || !Number.isSafeInteger(end) || since < 0 || end < since) {
    // A reversed window would look like a release with no observations.
    invalid('Use a valid comparison time range.');
  }
  const label = releaseLabel(release);
  const scope = { since, until: end, limit: GROUP_LIMIT };
  if (releaseKind === 'version') return { ...scope, appVersion: label };
  if (releaseKind === 'commit') return { ...scope, commit: label };
  return invalid('Select a version or a commit.');
}

function timingFigure({ kind, name, count, failed, p95Ms }: VersionTiming): VersionTiming {
  return { kind, name, count, failed, p95Ms };
}

function withSnapshots<T>(source: TraceObservabilitySource, request: VersionBaselineRequest, work: (reader: {
  now: number;
  stored: (release: string) => { savedAt: number; snapshot: VersionSnapshot } | undefined;
  snapshot: (release: string) => VersionSnapshot;
}) => T): Promise<T> {
  const now = (source.now ?? Date.now)();
  return withTraceFile(source, (query, shape) => {
    const context = makeReadContext(query, shape, { ...source, now: () => now });
    return work({
      now,
      stored: (release: string) => {
        if (!context.tables.has('release_baselines')) return undefined;
        const [row] = query('SELECT saved_at, snapshot FROM release_baselines WHERE kind = ? AND release = ?', [request.releaseKind, release]);
        return row === undefined ? undefined : { savedAt: Number(row.saved_at), snapshot: JSON.parse(String(row.snapshot)) as VersionSnapshot };
      },
      // These functions are consumed inside the same read transaction.
      snapshot: (release: string): VersionSnapshot => {
        const scope = releaseScope(request, release, now);
        const timings = timingReportInSnapshot(query, shape, scope, source, { includeFailures: false });
        const errors = readErrorGroups(context, scope);
        return {
          since: scope.since, until: scope.until,
          timings: timings.rows.map(timingFigure),
          errors: errors.rows.map(({ groupId, type, code, count }) => ({ groupId, type, code, count })),
          timingCount: timings.rows.reduce((sum, row) => sum + row.count, 0),
          errorCount: errors.rows.reduce((sum, row) => sum + row.count, 0),
          truncated: timings.truncated || errors.truncated,
        };
      },
    });
  });
}

const keyOf = ({ kind, name }: VersionTiming) => JSON.stringify([kind, name]);

function slowdowns(baseline: VersionSnapshot, candidate: VersionSnapshot, minCount: number): VersionComparison['slowdowns'] {
  const counts = new Map(baseline.timings.filter(row => row.count >= minCount).map(row => [keyOf(row), row]));
  return candidate.timings.flatMap(row => {
    const prior = counts.get(keyOf(row));
    // Require both a relative and an absolute change so rounding and tiny operations stay quiet.
    const threshold = prior === undefined ? Infinity : Math.max(5, prior.p95Ms * 0.2);
    return prior !== undefined && row.count >= minCount && row.p95Ms - prior.p95Ms >= threshold
      ? [{ baseline: prior, candidate: row }] : [];
  });
}

function newErrors(baseline: VersionSnapshot, candidate: VersionSnapshot, minCount: number): VersionComparison['newErrors'] {
  // An unseen group needs enough activity in both releases and more than one occurrence.
  if (Math.min(baseline.timingCount, candidate.timingCount) < minCount) return [];
  const known = new Set(baseline.errors.map(row => row.groupId));
  // Older baselines named only the error family. They cannot tell which messages it recorded.
  const wasKnown = (id: string) => known.has(id) || known.has(id.slice(0, 32));
  return candidate.errors.filter(row => row.count >= 2 && !wasKnown(row.groupId));
}

export async function compareVersions(source: TraceObservabilitySource, request: VersionComparisonQuery): Promise<VersionComparison> {
  const baselineLabel = releaseLabel(request.baseline);
  const candidateLabel = releaseLabel(request.candidate);
  const minCount = request.minCount ?? DEFAULT_MIN_COUNT;
  if (!Number.isSafeInteger(minCount) || minCount < 1) invalid('Minimum samples must be a positive integer.');
  if (baselineLabel === candidateLabel) invalid('Choose two different releases.');
  return withSnapshots(source, request, reader => {
    const saved = reader.stored(baselineLabel);
    const baseline = saved?.snapshot ?? reader.snapshot(baselineLabel);
    const candidate = reader.snapshot(candidateLabel);
    // An incomplete scan can hide a baseline group or bias a percentile.
    const complete = !baseline.truncated && !candidate.truncated;
    return {
      baseline, candidate, minCount, baselineSavedAt: saved?.savedAt ?? null,
      slowdowns: complete ? slowdowns(baseline, candidate, minCount) : [],
      newErrors: complete ? newErrors(baseline, candidate, minCount) : [],
    };
  });
}

export async function saveReleaseBaseline(
  source: TraceObservabilitySource, request: VersionBaselineRequest,
  use: <T>(write: (db: SqliteTraceDatabase) => Promise<T>) => Promise<T>,
): Promise<{ savedAt: number }> {
  const { savedAt, snapshot } = await withSnapshots(source, request, reader => ({
    savedAt: reader.now, snapshot: reader.snapshot(request.baseline),
  }));
  // An empty or partial capture must not replace a usable baseline.
  if (snapshot.truncated || snapshot.timingCount === 0) invalid('Choose a time range with complete timing data before saving a baseline.');
  const payload = JSON.stringify(snapshot);
  // Durable aggregates have their own storage budget outside normal retention.
  if (Buffer.byteLength(payload, 'utf8') > BASELINE_BYTES) invalid('Choose a smaller baseline range to save its summary.');
  await use(async db => db.transaction({ work: async () => {
    await db.exec({ sql: `CREATE TABLE IF NOT EXISTS release_baselines (
      kind TEXT NOT NULL, release TEXT NOT NULL, saved_at INTEGER NOT NULL, snapshot TEXT NOT NULL,
      PRIMARY KEY (kind, release)
    ) STRICT` });
    // Bound durable storage without evicting a baseline someone explicitly saved.
    const changed = await db.run({ sql: `INSERT INTO release_baselines (kind, release, saved_at, snapshot)
      SELECT ?, ?, ?, ? WHERE (SELECT count(*) FROM release_baselines) < ?
        OR EXISTS (SELECT 1 FROM release_baselines WHERE kind = ? AND release = ?)
      ON CONFLICT (kind, release) DO UPDATE SET saved_at = excluded.saved_at, snapshot = excluded.snapshot`,
      params: [request.releaseKind, request.baseline, savedAt, payload, BASELINE_LIMIT, request.releaseKind, request.baseline] });
    if (changed === 0) invalid('The trace store has reached its saved baseline limit.');
  } }));
  return { savedAt };
}

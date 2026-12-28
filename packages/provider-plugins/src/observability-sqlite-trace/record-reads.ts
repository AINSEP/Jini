import type { DeclaredRecord, DeclaredRecordQuery, RecordKind, RecordKindSummary } from '@jini-ai/core/contracts/observability-module';
import type { SqliteTraceRow } from './contract.js';
import { all, equals, limitOf, none, numberOf, page, read, textOf, within, type ReadContext, type TraceObservabilitySource } from './observability-read-context.js';
import { KINDS, RECORDS } from './record-storage.js';
import { WITHHELD } from './withheld-schema.js';

function recordOf(row: SqliteTraceRow): DeclaredRecord {
  return {
    id: String(row.id), kind: String(row.kind), at: Number(row.at), app: String(row.app),
    version: textOf(row.version), launchId: textOf(row.launch_id), traceId: textOf(row.trace_id),
    runId: textOf(row.run_id), testRunId: textOf(row.test_run_id), outcome: row.outcome as DeclaredRecord['outcome'],
    durationMs: numberOf(row.duration_ms), failed: Number(row.failed) === 1, fields: JSON.parse(String(row.visible_fields)),
  };
}

function kindsOf(context: ReadContext, drops: ReadonlyMap<string, ReadonlyMap<string, number>>) {
  if (!context.tables.has(KINDS)) return { kinds: [] };
  const kinds: RecordKindSummary[] = context.query(`SELECT declaration FROM ${KINDS} ORDER BY name`).map(row => {
    const declaration = JSON.parse(String(row.declaration)) as RecordKind;
    return { declaration, dropped: Object.fromEntries(drops.get(declaration.name) ?? []) };
  });
  return { kinds, droppedUnknown: Object.fromEntries(drops.get('') ?? []) };
}

function latestOnly(query: DeclaredRecordQuery) {
  if (query.latest !== true) return undefined;
  // A snapshot tests only the indexed identity group. History is left intact.
  return { sql: `(r.latest_id IS NULL OR NOT EXISTS (SELECT 1 FROM ${RECORDS} newer
    WHERE newer.kind = r.kind AND newer.latest_id = r.latest_id AND (newer.at, newer.id) > (r.at, r.id)))`, params: [] };
}

function recordsOf(context: ReadContext, query: DeclaredRecordQuery, app: string | undefined) {
  if (!context.tables.has(RECORDS)) return none<DeclaredRecord>();
  const limit = limitOf(query, 50, 200);
  const { sql, params } = all([
    equals('r.app', app), equals('r.kind', query.kind), equals('r.id', query.recordId), equals('r.version', query.appVersion),
    equals('r.outcome', query.outcome), within('r.at', query, context), latestOnly(query),
  ]);
  // A pending sweep can hide linked data before it has had time to rewrite the whole trace.
  const withheld = context.tables.has(WITHHELD) ? `EXISTS (SELECT 1 FROM ${WITHHELD} held
    WHERE held.app = r.app AND held.scenario = r.scenario AND held."commit" = r."commit"
      AND held.trace_id = r.trace_id AND held.owner_token IS NULL)` : '0';
  const rows = context.query(`SELECT r.*, CASE WHEN ${withheld} THEN '{}' ELSE fields END AS visible_fields
    FROM ${RECORDS} r WHERE ${sql} ORDER BY r.at DESC, r.id DESC LIMIT ?`, [...params, limit + 1]);
  return page(rows.map(recordOf), limit);
}

/** Opens the file read-only, using only the declarations retained inside it. */
export function createDeclaredRecordReader(source: TraceObservabilitySource, drops: ReadonlyMap<string, ReadonlyMap<string, number>> = new Map()) {
  return {
    readRecordKinds: () => read(source, context => kindsOf(context, drops)),
    readRecords: (query: DeclaredRecordQuery) => read(source, context => recordsOf(context, query, source.productApp)),
  };
}

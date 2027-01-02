import type { ResourceSampleRecord, SpanEnd, SpanStart, SqliteTraceTags, TraceErrorRecord } from './contract.js';
import { boundedField, shortened, attributeJson, isTracePseudonym, mask, maskErrorText } from './redaction.js';
import { ERROR_KEY, SPAN_KEY, remove, update, upsert, type Statement } from './statements.js';

/** Evidence text is bounded like a stack: a guard's samples must fit one row, not grow the file. */
const MAX_DETAILS_CHARS = 16_384;
const MAX_STDERR_CHARS = 2_048;
const GUARD_ID_FIELDS: ReadonlySet<string> = new Set(['traceId', 'runId', 'turnId', 'openChatId']);

interface RowSettings {
  tags: SqliteTraceTags;
  secrets: readonly string[];
  homeDir?: string | undefined;
}

type Masked = (text: string) => string;

function optionalText(text: string | undefined, masked: Masked): string | null {
  return text === undefined ? null : masked(text);
}

export function spanStartStatement({ input, settings }: { input: SpanStart; settings: RowSettings }): Statement {
  const { completion } = input;
  // Browser retries and ID collisions must never modify a row that already exists.
  const completed = completion === undefined ? {} : {
    ended_at: completion.endedAt, outcome: mask({ text: completion.outcome, secrets: settings.secrets }), failed: completion.failed ? 1 : 0,
  };
  return upsert({ table: 'spans', conflictOn: SPAN_KEY, ...(completion === undefined ? {} : { updateWhere: '0' }), row: {
    ...completed,
    ...settings.tags, span_id: input.spanId, trace_id: input.traceId, parent_span_id: input.parentSpanId,
    kind: mask({ text: input.kind, secrets: settings.secrets }), name: mask({ text: input.name, secrets: settings.secrets }), started_at: input.startedAt,
    ...(input.testRunName === undefined ? {} : { test_run_name: mask({ text: input.testRunName, secrets: settings.secrets }) }),
    attributes: attributeJson({ value: input.attributes, masked: text => mask({ text, secrets: settings.secrets }) }),
  } });
}

export function spanEndStatement({ input, settings }: { input: SpanEnd; settings: RowSettings }): Statement {
  const { tags, secrets, homeDir } = settings;
  const masked: Masked = text => mask({ text, secrets });
  return update({ table: 'spans', where: { ...tags, span_id: input.spanId }, row: {
    ...(input.name === undefined ? {} : { name: masked(input.name) }),
    ended_at: input.endedAt, outcome: masked(input.outcome), failed: input.failed ? 1 : 0,
    ...(input.attributes === undefined ? {} : { attributes: attributeJson({ value: input.attributes, masked }) }),
    error_type: optionalText(input.errorType, masked),
    error_message: optionalText(input.errorMessage, text => maskErrorText({ text, secrets, homeDir })),
  } });
}

export function spanDiscardStatement({ input, settings }: { input: { readonly spanId: string }; settings: RowSettings }): Statement {
  return remove({ table: 'spans', where: { ...settings.tags, span_id: input.spanId } });
}

// Mask strings before serialization. A ten-digit RSS value can look like a phone number.
function errorDetails(input: TraceErrorRecord, masked: Masked): string | null {
  const { details } = input;
  if (details === undefined) return null;
  if (typeof details === 'string') return boundedField(input, masked(details), MAX_DETAILS_CHARS);
  const json = JSON.stringify(details, (key, value: unknown) => {
    if (typeof value !== 'string') return value;
    // Structured guard identifiers have already passed admission. Preserve their joins.
    if (GUARD_ID_FIELDS.has(key) && isTracePseudonym(value)) return value;
    // The end of stderr names the failure. Mask all of it before cutting, so a cut cannot expose a secret.
    return key === 'stderr' ? masked(value).slice(-MAX_STDERR_CHARS) : masked(value);
  });
  if (json.length <= MAX_DETAILS_CHARS) return json;
  shortened.add(input);
  return '{"truncated":true}';
}

/** A saved row gives way only to the real cause of a placeholder, or, when its ID came from outside
 * (`provisional`), to any later report that may replace a row. */
export const REPLACEABLE_ERROR = '(errors.synthetic = 1 AND excluded.synthetic = 0) OR errors.provisional = 1';

// A failed run's placeholder holds the trace that opens the run's steps. The incident that replaces it
// keeps that trace, with its own (a request's, say) beside it in the attributes.
const RUN_TRACE_KEPT = {
  trace_id: `CASE WHEN errors.provisional = 1 THEN excluded.trace_id
    WHEN (errors.run_failure = 1 OR errors.operation = 'run.failure') AND errors.trace_id IS NOT NULL THEN errors.trace_id
    ELSE COALESCE(excluded.trace_id, errors.trace_id) END`,
  attributes: `CASE WHEN errors.provisional = 1 THEN excluded.attributes
    WHEN (errors.run_failure = 1 OR errors.operation = 'run.failure') AND excluded.trace_id <> errors.trace_id
    THEN json_set(excluded.attributes, '$."incident.trace_id"', excluded.trace_id) ELSE excluded.attributes END`,
};

export function errorStatement({ input, settings, blank }: { input: TraceErrorRecord; settings: RowSettings; blank?: boolean }): Statement {
  const secrets = [...settings.secrets, ...(input.exactSecrets ?? [])];
  // Every text of a saved error is masked alike; `operation` can be a route, which the folder rule would cut.
  const masked: Masked = text => maskErrorText({ text, secrets, homeDir: settings.homeDir });
  // Retry reports share an ID. Only an actual cause can upgrade a placeholder.
  return upsert({ table: 'errors', conflictOn: ERROR_KEY,
    updateWhere: input.keepExisting ? '0' : REPLACEABLE_ERROR, assign: blank ? { ...RUN_TRACE_KEPT, attributes: 'excluded.attributes' } : RUN_TRACE_KEPT, row: {
    provisional: input.keepExisting ? 1 : null,
    synthetic: input.synthetic ? 1 : 0,
    self_test: input.selfTest ? 1 : 0,
    ...settings.tags, error_id: input.errorId, operation: mask({ text: input.operation, secrets }),
    label: optionalText(input.label, masked),
    level: optionalText(input.level, masked),
    code: optionalText(input.code, masked),
    trace_id: input.traceId ?? null, span_id: input.spanId ?? null,
    message: boundedField(input, masked(input.message), 8_192),
    stack: optionalText(input.stack, text => boundedField(input, masked(text), 32_768)),
    details: errorDetails(input, masked),
    attributes: attributeJson({ value: input.attributes, masked }), occurred_at: input.occurredAt,
  } });
}

function nonNegativeFraction(value: number | undefined): number | null {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : null;
}

/** One resource sample; a repeated ts/role/pid in the same context is the same reading and updates in place. */
export function resourceSampleStatement({ input, settings }: { input: ResourceSampleRecord; settings: RowSettings }): Statement {
  return upsert({ table: 'resource_samples', conflictOn: [], row: {
    ...settings.tags, ts: input.ts, role: input.role, pid: input.pid,
    rss: input.rss, heap_used: input.heapUsed ?? null, external: input.external ?? null,
    array_buffers: input.arrayBuffers ?? null, machine_load_1: nonNegativeFraction(input.machineLoad1),
    cpu_cores: nonNegativeFraction(input.cpuCores),
    sqlite_memory_used: input.sqliteMemoryUsed ?? null,
    event_log_retained_bytes: input.eventLogRetainedBytes ?? null,
    trace_id: input.traceId ?? null, run_id: input.runId ?? null, turn_id: input.turnId ?? null,
  } });
}

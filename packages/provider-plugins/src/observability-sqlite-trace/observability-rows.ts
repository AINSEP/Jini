import type { ResourceSampleRecord, SpanEnd, SpanStart, SqliteTraceTags, TraceErrorRecord } from './contract.js';
import { attributeJson, isTracePseudonym, mask, maskErrorText } from './redaction.js';
import { ERROR_KEY, SPAN_KEY, update, upsert, type Statement } from './statements.js';

/** Evidence text is bounded like a stack: a guard's samples must fit one row, not grow the file. */
const MAX_DETAILS_CHARS = 16_384;
const GUARD_ID_FIELDS: ReadonlySet<string> = new Set(['traceId', 'runId', 'turnId', 'openChatId']);

interface RowSettings {
  tags: SqliteTraceTags;
  secrets: readonly string[];
  homeDir?: string | undefined;
}

function optionalText({ text, secrets }: { text: string | undefined; secrets: readonly string[] }): string | null {
  return text === undefined ? null : mask({ text, secrets });
}

function optionalErrorText({ text, secrets, homeDir }: { text: string | undefined; secrets: readonly string[]; homeDir: string | undefined }): string | null {
  return text === undefined ? null : maskErrorText({ text, secrets, homeDir });
}

export function spanStartStatement({ input, settings }: { input: SpanStart; settings: RowSettings }): Statement {
  return upsert({ table: 'spans', conflictOn: SPAN_KEY, row: {
    ...settings.tags, span_id: input.spanId, trace_id: input.traceId, parent_span_id: input.parentSpanId,
    kind: input.kind, name: mask({ text: input.name, secrets: settings.secrets }), started_at: input.startedAt,
    attributes: attributeJson({ value: input.attributes, secrets: settings.secrets }),
  } });
}

export function spanEndStatement({ input, settings }: { input: SpanEnd; settings: RowSettings }): Statement {
  const { tags, secrets, homeDir } = settings;
  return update({ table: 'spans', where: { ...tags, span_id: input.spanId }, row: {
    ended_at: input.endedAt, outcome: mask({ text: input.outcome, secrets }), failed: input.failed ? 1 : 0,
    ...(input.attributes === undefined ? {} : { attributes: attributeJson({ value: input.attributes, secrets }) }),
    error_type: optionalText({ text: input.errorType, secrets }),
    error_message: optionalErrorText({ text: input.errorMessage, secrets, homeDir }),
  } });
}

// Mask strings before serialization. A ten-digit RSS value can look like a phone number.
function errorDetails({ details, secrets }: { details: TraceErrorRecord['details']; secrets: readonly string[] }): string | null {
  if (details === undefined) return null;
  if (typeof details === 'string') return mask({ text: details, secrets }).slice(0, MAX_DETAILS_CHARS);
  const json = JSON.stringify(details, (key, value: unknown) => {
    if (typeof value !== 'string') return value;
    // Structured guard identifiers have already passed admission. Preserve their joins.
    if (GUARD_ID_FIELDS.has(key) && isTracePseudonym(value)) return value;
    return mask({ text: value, secrets });
  });
  return json.length <= MAX_DETAILS_CHARS ? json : '{"truncated":true}';
}

export function errorStatement({ input, settings }: { input: TraceErrorRecord; settings: RowSettings }): Statement {
  const secrets = [...settings.secrets, ...(input.exactSecrets ?? [])];
  // Retry reports share an ID. Only an actual cause can upgrade a placeholder.
  return upsert({ table: 'errors', conflictOn: ERROR_KEY,
    updateWhere: 'errors.synthetic = 1 AND excluded.synthetic = 0', row: {
    synthetic: input.synthetic ? 1 : 0,
    ...settings.tags, error_id: input.errorId, operation: mask({ text: input.operation, secrets }),
    label: optionalText({ text: input.label, secrets }),
    level: optionalText({ text: input.level, secrets }),
    code: optionalText({ text: input.code, secrets }),
    trace_id: input.traceId ?? null, span_id: input.spanId ?? null,
    message: maskErrorText({ text: input.message, secrets, homeDir: settings.homeDir }).slice(0, 8_192),
    stack: optionalErrorText({ text: input.stack, secrets, homeDir: settings.homeDir })?.slice(0, 32_768) ?? null,
    details: errorDetails({ details: input.details, secrets }),
    attributes: attributeJson({ value: input.attributes, secrets }), occurred_at: input.occurredAt,
  } });
}

/** One resource sample; a repeated ts/role/pid in the same context is the same reading and updates in place. */
export function resourceSampleStatement({ input, settings }: { input: ResourceSampleRecord; settings: RowSettings }): Statement {
  return upsert({ table: 'resource_samples', conflictOn: [], row: {
    ...settings.tags, ts: input.ts, role: input.role, pid: input.pid,
    rss: input.rss, heap_used: input.heapUsed ?? null, external: input.external ?? null,
    array_buffers: input.arrayBuffers ?? null,
    sqlite_memory_used: input.sqliteMemoryUsed ?? null,
    event_log_retained_bytes: input.eventLogRetainedBytes ?? null,
    trace_id: input.traceId ?? null, run_id: input.runId ?? null, turn_id: input.turnId ?? null,
  } });
}

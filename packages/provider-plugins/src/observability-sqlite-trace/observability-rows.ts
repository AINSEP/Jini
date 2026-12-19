import type { SpanEnd, SpanStart, SqliteTraceTags, TraceErrorRecord } from './contract.js';
import { attributeJson, mask } from './redaction.js';
import { ERROR_KEY, SPAN_KEY, update, upsert, type Statement } from './statements.js';

interface RowSettings {
  tags: SqliteTraceTags;
  secrets: readonly string[];
}

function optionalText({ text, secrets }: { text: string | undefined; secrets: readonly string[] }): string | null {
  return text === undefined ? null : mask({ text, secrets });
}

export function spanStartStatement({ input, settings }: { input: SpanStart; settings: RowSettings }): Statement {
  return upsert({ table: 'spans', conflictOn: SPAN_KEY, row: {
    ...settings.tags, span_id: input.spanId, trace_id: input.traceId, parent_span_id: input.parentSpanId,
    kind: input.kind, name: mask({ text: input.name, secrets: settings.secrets }), started_at: input.startedAt,
    attributes: attributeJson({ value: input.attributes, secrets: settings.secrets }),
  } });
}

export function spanEndStatement({ input, settings }: { input: SpanEnd; settings: RowSettings }): Statement {
  const { tags, secrets } = settings;
  return update({ table: 'spans', where: { ...tags, span_id: input.spanId }, row: {
    ended_at: input.endedAt, outcome: mask({ text: input.outcome, secrets }), failed: input.failed ? 1 : 0,
    ...(input.attributes === undefined ? {} : { attributes: attributeJson({ value: input.attributes, secrets }) }),
    error_type: optionalText({ text: input.errorType, secrets }),
    error_message: optionalText({ text: input.errorMessage, secrets }),
  } });
}

export function errorStatement({ input, settings }: { input: TraceErrorRecord; settings: RowSettings }): Statement {
  const secrets = [...settings.secrets, ...(input.exactSecrets ?? [])];
  return upsert({ table: 'errors', conflictOn: ERROR_KEY, row: {
    ...settings.tags, error_id: input.errorId, operation: mask({ text: input.operation, secrets }),
    label: optionalText({ text: input.label, secrets }),
    level: optionalText({ text: input.level, secrets }),
    trace_id: input.traceId ?? null, span_id: input.spanId ?? null,
    message: mask({ text: input.message, secrets }).slice(0, 8_192),
    stack: optionalText({ text: input.stack, secrets })?.slice(0, 32_768) ?? null,
    attributes: attributeJson({ value: input.attributes, secrets }), occurred_at: input.occurredAt,
  } });
}

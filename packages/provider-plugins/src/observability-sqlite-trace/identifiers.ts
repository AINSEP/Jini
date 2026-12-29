import { createConsoleLogger } from '@jini-ai/core/primitives';
import { createHash, createHmac } from 'node:crypto';
import type { AiTraceEvent, AiTraceRunStarted } from '@jini-ai/core/contracts/ai-trace';
import { admitTelemetryAttributes, createTelemetryAttributeDiagnostic, isTelemetryAlias, telemetryAliasScope, type OperationAttributes } from '@jini-ai/core/contracts/observability';
import type { ObservabilitySignal } from '@jini-ai/core/contracts/observability-module';
import { isIncidentId, UNAVAILABLE_ERROR_ID } from '@jini-ai/core/errors/reporter';
import type { ResourceSampleRecord, SqliteTraceTags, SpanEnd, SpanStart, TraceErrorRecord } from './contract.js';
import { isIdentityAttribute, isTracePseudonym, mask } from './redaction.js';

const attributeLogger = createConsoleLogger({ prefix: '[observability]' });

const MAX_ID_LENGTH = 4096;
const NON_OPAQUE = /[\s\p{Cc}\p{Cf}\p{Cs}]/u;

function isOpaqueId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH && !NON_OPAQUE.test(value);
}

class InvalidTraceIdentifierError extends TypeError {
  readonly code = 'sqlite_trace_invalid_identifier' as const;

  constructor(field: string) {
    super(`SQLite trace identifier ${field} must be a non-empty opaque identifier of at most ${MAX_ID_LENGTH} characters.`);
  }
}

const CONVERSATION_FIELDS: ReadonlySet<string> = new Set([
  'sessionId', 'openChatId', 'gen_ai.conversation.id', 'guard.open_chat_id',
]);

/** The app and field scope stay stable across releases and changes to the redaction configuration. */
function conversationAlias(app: string) {
  const key = createHash('sha256').update(telemetryAliasScope(app)).digest();
  return (value: string) => `~${createHmac('sha256', key).update(value).digest('base64url')}`;
}

function scopedAlias(tags: SqliteTraceTags, secrets: readonly string[]) {
  // Independent writers in the same scope share the same key regardless of secret list order.
  const key = createHash('sha256').update(JSON.stringify([
    'jini.sqlite-trace.identifiers.v1', tags.app, tags.scenario, tags.commit, [...new Set(secrets)].sort(),
  ])).digest();
  return (value: string) => `~${createHmac('sha256', key).update(value).digest('base64url')}`;
}

export function sessionLookupIds(tags: SqliteTraceTags, value: string, secrets: readonly string[] | undefined): readonly [string, string, string | null] {
  if (isTracePseudonym(value)) return [value, value, null];
  return [conversationAlias(tags.app)(value), value, secrets === undefined ? null : scopedAlias(tags, secrets)(value)];
}

type ProtectId = (field: string, value: string) => string;

/** `extra` are one report's own secrets. They are kept out of the key, so the same id gets the same
 * alias with or without them. */
function protectId({ tags, secrets }: { tags: SqliteTraceTags; secrets: readonly string[] }, extra: readonly string[] = []): ProtectId {
  const pseudonym = scopedAlias(tags, secrets);
  const hidden = [...secrets, ...extra];
  const alias = conversationAlias(tags.app);
  return (field, value) => {
    if (!isOpaqueId(value)) {
      throw new InvalidTraceIdentifierError(field);
    }
    // Reserve the pseudonym namespace so an input cannot collide with a stored alias.
    if (isTracePseudonym(value)) throw new InvalidTraceIdentifierError(field);
    if (CONVERSATION_FIELDS.has(field)) return alias(value);
    // Exact secrets must also match inside composite identifiers such as turn IDs.
    const exactMatch = hidden.some(secret => secret.length > 0 && value.includes(secret));
    // Canonical incident references can look like card numbers. Keep these references searchable
    // and joinable across the error report, the trace event, and the tool's response.
    const incident = field === 'errorId' && isIncidentId(value);
    if (exactMatch || (!incident && mask({ text: value, secrets: hidden }) !== value)) {
      return pseudonym(value);
    }
    return value;
  };
}

function optionalId<T extends null | undefined>(protect: ProtectId, field: string, value: string | T): string | T {
  return value == null ? value : protect(field, value);
}

function traceTurn<T extends { traceId: string; turnId: string }>(input: T, protect: ProtectId): T {
  return { ...input, traceId: protect('traceId', input.traceId), turnId: protect('turnId', input.turnId) };
}

function runStart(event: AiTraceRunStarted, protect: ProtectId): AiTraceRunStarted {
  const { parentTrace } = event;
  return {
    ...event,
    traceId: protect('traceId', event.traceId),
    runId: protect('runId', event.runId),
    agentId: protect('agentId', event.agentId),
    sessionId: optionalId(protect, 'sessionId', event.sessionId),
    // A resumed run can point at an independently recorded span.
    ...(parentTrace === undefined ? {} : { parentTrace: {
      traceId: protect('parentTrace.traceId', parentTrace.traceId),
      spanId: protect('parentTrace.spanId', parentTrace.spanId),
    } }),
  };
}

function aiEvent(event: AiTraceEvent, protect: ProtectId): AiTraceEvent {
  switch (event.kind) {
    case 'run_started': return runStart(event, protect);
    case 'model_turn': return traceTurn(event, protect);
    case 'tool_call': {
      const { errorId, ...call } = event;
      const receipt = isIncidentId(errorId) && errorId !== UNAVAILABLE_ERROR_ID ? protect('errorId', errorId) : undefined;
      return { ...traceTurn(call, protect), toolCallId: protect('toolCallId', call.toolCallId),
        ...(receipt === undefined ? {} : { errorId: receipt }) };
    }
    case 'run_finished': return { ...event, traceId: protect('traceId', event.traceId) };
  }
}

type AttributePolicy = { alias: (value: string) => string; maskName: (name: string) => string; onDrop: (name: string) => void };

function attributes(input: OperationAttributes | undefined, protect: ProtectId, policy: AttributePolicy): OperationAttributes | undefined {
  if (input === undefined) return undefined;
  const admitted = admitTelemetryAttributes(input, { ...policy, mask: text => text });
  // Only well-known identity fields participate in non-conversation joins.
  const result: Record<string, OperationAttributes[string]> = Object.create(null);
  for (const [name, value] of Object.entries(admitted)) {
    if (!isIdentityAttribute(name) || typeof value !== 'string' || isTracePseudonym(value)) {
      result[name] = value;
    } else if (isOpaqueId(value)) {
      result[name] = protect(name, value);
    } else {
      policy.onDrop(name);
    }
  }
  return result;
}

function traceError(input: TraceErrorRecord, protect: ProtectId, policy: AttributePolicy): TraceErrorRecord {
  return {
    ...input,
    errorId: protect('errorId', input.errorId),
    traceId: optionalId(protect, 'traceId', input.traceId),
    spanId: optionalId(protect, 'spanId', input.spanId),
    attributes: attributes(input.attributes, protect, policy),
    details: details(input.details, protect),
  };
}

function sample(input: ResourceSampleRecord, protect: ProtectId): ResourceSampleRecord {
  return {
    ...input,
    traceId: optionalId(protect, 'traceId', input.traceId),
    runId: optionalId(protect, 'runId', input.runId),
    turnId: optionalId(protect, 'turnId', input.turnId),
  };
}

function details(input: TraceErrorRecord['details'], protect: ProtectId): TraceErrorRecord['details'] {
  // Free-form details are handled by the text redactor. Structured guard data shares the same IDs.
  if (input === undefined || typeof input === 'string') return input;
  return {
    samples: input.samples.map(reading => sample(reading, protect)),
    holders: { ...input.holders, openChatId: optionalId(protect, 'openChatId', input.holders.openChatId) },
  };
}

/** The ids an observability signal is joined by. */
function signalIds(input: ObservabilitySignal, protect: ProtectId): ObservabilitySignal {
  switch (input.kind) {
    case 'ai_run_timing':
    case 'ai_run_retry':
      return { ...input, traceId: protect('traceId', input.traceId), runId: protect('runId', input.runId) };
    case 'job_run':
      return { ...input, jobId: protect('jobId', input.jobId),
        ...(input.traceId == null ? {} : { traceId: protect('traceId', input.traceId) }) };
    default:
      return input;
  }
}

export function createTraceIdentifiers(settings: { tags: SqliteTraceTags; secrets: readonly string[] }) {
  const protect = protectId(settings);
  const conversation = conversationAlias(settings.tags.app);
  // Browser events may already carry a protected alias. Re-keying it would break their joins.
  const alias = (value: string) => isTelemetryAlias(value) ? value : conversation(value);
  const onDrop = createTelemetryAttributeDiagnostic(globalThis, name => attributeLogger.warn({ message: 'Dropped an attribute.' }, { meta: { name } }));
  const policy = { alias, onDrop, maskName: (text: string) => mask({ text, secrets: settings.secrets }) };
  return {
    event: (event: AiTraceEvent) => aiEvent(event, protect),
    turn: <T extends { traceId: string; turnId: string }>(input: T) => traceTurn(input, protect),
    sample: (input: ResourceSampleRecord) => sample(input, protect),
    signal: (input: ObservabilitySignal) => signalIds(input, protect),
    span: (input: SpanStart): SpanStart => ({
      ...input,
      spanId: protect('spanId', input.spanId),
      traceId: optionalId(protect, 'traceId', input.traceId),
      parentSpanId: optionalId(protect, 'parentSpanId', input.parentSpanId),
      attributes: attributes(input.attributes, protect, policy),
    }),
    spanEnd: (input: SpanEnd): SpanEnd => ({
      ...input, spanId: protect('spanId', input.spanId), attributes: attributes(input.attributes, protect, policy),
    }),
    spanRef: (input: { readonly spanId: string }) => ({ spanId: protect('spanId', input.spanId) }),
    error: (input: TraceErrorRecord): TraceErrorRecord => {
      if (input.exactSecrets === undefined || input.exactSecrets.length === 0) return traceError(input, protect, policy);
      const secrets = [...settings.secrets, ...input.exactSecrets];
      return traceError(input, protectId(settings, input.exactSecrets), { alias, onDrop, maskName: text => mask({ text, secrets }) });
    },
  };
}

/** @module json-event-stream-shared
 * Shared types and pure helpers of the multi-CLI JSON event parser: what `json-event-stream.ts`
 * (the dispatcher) and each agent's `defs/<agent>/event-stream.ts` handler both use. Internal to
 * the package; not exported from `index.ts`.
 *
 * This file is a leaf at runtime: it must load no handler module, because the handlers import it
 * and the dispatcher imports the handlers. The per-agent state types below are therefore
 * statement-level `import type`. Under `verbatimModuleSyntax` an inline `import { type X }` is
 * emitted as `import {} from` and still loads the module, which would close the cycle again. */
import type { AntigravityStreamState } from './defs/antigravity/event-stream.js';
import type { CodexStreamState } from './defs/codex/event-stream.js';
import type { CursorStreamState } from './defs/cursor-agent/event-stream.js';
import type { LegacyGoogleStreamState } from './defs/gemini/event-stream.js';
import type { OpenCodeStreamState } from './defs/opencode/event-stream.js';

export type JsonObject = Record<string, unknown>;
export type StreamEvent = Record<string, unknown>;
export type StreamEventHandler = (event: StreamEvent) => void;

export type ParserState = {
  antigravity: AntigravityStreamState;
  cursor: CursorStreamState;
  opencode: OpenCodeStreamState;
  codex: CodexStreamState;
  legacyGoogle: LegacyGoogleStreamState;
};

export type Usage = {
  input_tokens?: number;
  output_tokens?: number;
  thought_tokens?: number;
  cached_read_tokens?: number;
  cached_write_tokens?: number;
};

/** One vendor frame translator: returns `true` when it handled the frame, `false` to fall back to `raw`. */
export type FrameHandler = (obj: JsonObject, onEvent: StreamEventHandler, state: ParserState) => boolean;

/** `[vendor field, Usage field]` pairs, in the emitted key order. */
export type UsageFields = ReadonlyArray<readonly [string, keyof Usage]>;

export function isRecord(required: { value: unknown }, _optional: Record<string, never> = {}): required is { value: JsonObject } {
  const { value } = required;
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

/** Read a validated record without losing the type when the value is passed inline. */
export function getRecord(required: { value: unknown }, _optional: Record<string, never> = {}): JsonObject | undefined {
  return isRecord(required) ? required.value : undefined;
}

export function nonEmptyString({ value }: { value: unknown }, _optional: Record<string, never> = {}): string | null {
  return typeof value === 'string' && value ? value : null;
}

export function trimmedNonBlank({ value }: { value: unknown }, _optional: Record<string, never> = {}): string | null {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed || null;
}

export function optionalString({ value }: { value: unknown }, _optional: Record<string, never> = {}): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function optionalNumber({ value }: { value: unknown }, _optional: Record<string, never> = {}): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

/** Copies the numeric vendor counters named in `fields` into a `Usage`, skipping absent ones. */
export function pickUsage({ source, fields }: { source: JsonObject; fields: UsageFields }, _optional: Record<string, never> = {}): Usage {
  const usage: Usage = {};
  for (const [from, to] of fields) {
    const value = source[from];
    if (typeof value === 'number') usage[to] = value;
  }
  return usage;
}

/** Routes a record frame to the handler registered for its `type`; unknown types are unhandled. */
export function dispatchFrame({ handlers, obj, onEvent, state }: {
  handlers: ReadonlyMap<unknown, FrameHandler>;
  obj: JsonObject;
  onEvent: StreamEventHandler;
  state: ParserState;
}, _optional: Record<string, never> = {}): boolean {
  const handler = handlers.get(obj.type);
  return handler ? handler(obj, onEvent, state) : false;
}

export function safeParseJson({ value }: { value: unknown }, _optional: Record<string, never> = {}): unknown {
  if (value == null) return null;
  if (typeof value === 'object') return value;
  if (typeof value !== 'string') return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export function stringifyContent({ value }: { value: unknown }, _optional: Record<string, never> = {}): string {
  if (typeof value === 'string') return value;
  if (value == null) return '';
  try {
    return JSON.stringify(value);
  } catch {
    // Current callers pass JSON.parse results or their fields, which cannot contain cycles or
    // BigInts, so stringify cannot throw. Keep this fallback for future non-JSON callers without
    // forcing a coverage test around data the current parser cannot produce.
    return String(value);
  }
}

function isNonNullObject(value: unknown): value is object {
  return value !== null && typeof value === 'object';
}

/** Unwrap string/record error envelopes, retaining string or numeric codes alongside messages. */
export function extractErrorMessage({ value: input, fallback }: { value: unknown; fallback: string }, _optional: Record<string, never> = {}): string {
  if (typeof input === 'string') {
    const parsed = safeParseJson({ value: input });
    return isNonNullObject(parsed) ? extractErrorMessage({ value: parsed, fallback: input }) : input;
  }
  const value = getRecord({ value: input });
  if (!value) return fallback;
  const message = extractRecordErrorMessage({ value, fallback: '' });
  const code = typeof value.code === 'number' ? String(value.code) : trimmedNonBlank({ value: value.code });
  return (code ? [code, message].filter(Boolean).join(': ') : message) || fallback;
}

/** Field precedence for an error object: detail, message (itself maybe JSON), error, data, name. */
function extractRecordErrorMessage({ value, fallback }: { value: JsonObject; fallback: string }): string {
  const detail = nonEmptyString({ value: value.detail });
  if (detail) return detail;
  const message = nonEmptyString({ value: value.message });
  if (message) return extractErrorMessage({ value: message, fallback: message });
  const error = nonEmptyString({ value: value.error });
  if (error) return error;
  if (isNonNullObject(value.error)) return extractErrorMessage({ value: value.error, fallback });
  const dataMessage = isNonNullObject(value.data) ? extractErrorMessage({ value: value.data, fallback: '' }) : '';
  return dataMessage || nonEmptyString({ value: value.name }) || fallback;
}

export function initializingStatus({ obj }: { obj: JsonObject }, _optional: Record<string, never> = {}): StreamEvent {
  return { type: 'status', label: 'initializing', model: optionalString({ value: obj.model }) };
}

/** Ordered status buckets: the first rule whose exact alias or prefix matches wins; else `pending`. */
const TODO_STATUS_RULES: ReadonlyArray<{ status: string; exact: string[]; prefixes: string[] }> = [
  { status: 'completed', exact: ['complete', 'done'], prefixes: ['completed'] },
  { status: 'in_progress', exact: ['doing', 'active'], prefixes: ['in_progress'] },
  { status: 'stopped', exact: [], prefixes: ['stopped', 'failed', 'blocked', 'canceled', 'cancelled'] },
];

function normalizeTodoStatus(value: unknown): string {
  const status = typeof value === 'string'
    ? value.trim().toLowerCase().replace(/[-\s]+/g, '_')
    : '';
  const rule = TODO_STATUS_RULES.find(
    (candidate) => candidate.exact.includes(status) || candidate.prefixes.some((prefix) => status.startsWith(prefix)),
  );
  return rule ? rule.status : 'pending';
}

/** Text fields of a to-do item in precedence order; the first string-typed one wins, even when empty. */
const TODO_CONTENT_FIELDS = ['content', 'label', 'description', 'text'] as const;

function todoFromItem(value: unknown): JsonObject | null {
  const raw = getRecord({ value });
  if (!raw) return null;
  const field = TODO_CONTENT_FIELDS.find((key) => typeof raw[key] === 'string');
  const content = field ? (raw[field] as string) : '';
  if (!content) return null;
  return {
    content,
    status: raw.completed === true
      ? 'completed'
      : normalizeTodoStatus(raw.status),
  };
}

// Takes `unknown[]`, not `unknown`: every real call site
// (`todoWriteInputFromParsedValue`'s three call sites and
// `codexTodoListInput`) already runs `Array.isArray(...)` before calling in,
// so a runtime `!Array.isArray` guard here was dead code for every real
// caller. Narrowed the parameter type to remove the branch instead of
// padding a test around unreachable data.
export function todoWriteInputFromItems({ items }: { items: unknown[] }, _optional: Record<string, never> = {}): JsonObject | null {
  const todos = items
    .map(todoFromItem)
    .filter((todo): todo is JsonObject => todo !== null);
  return todos.length > 0 ? { todos } : null;
}

export function todoWriteInputFromParsedValue({ value }: { value: unknown }, _optional: Record<string, never> = {}): JsonObject | null {
  if (Array.isArray(value)) return todoWriteInputFromItems({ items: value });
  const record = getRecord({ value });
  if (!record) return null;
  if (Array.isArray(record.todos)) return todoWriteInputFromItems({ items: record.todos });
  if (Array.isArray(record.todo)) return todoWriteInputFromItems({ items: record.todo });
  return null;
}

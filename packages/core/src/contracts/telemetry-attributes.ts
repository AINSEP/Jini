import type { OperationAttributes } from './observability-module/trace-context.js';

const PRIVATE_WORDS: ReadonlySet<string> = new Set([
  'prompt', 'prompts', 'completion', 'completions', 'content', 'message', 'messages', 'text',
  'body', 'input', 'output', 'query', 'email', 'emails', 'phone', 'phones', 'telephone', 'mobile', 'address',
  'addresses', 'street', 'contact', 'password', 'secret', 'credential', 'credentials',
  'cost', 'costs', 'price', 'prices', 'usd', 'currency', 'dollars', 'cents',
]);
const CONTENT_MEASUREMENTS: ReadonlySet<string> = new Set(['tokens', 'bytes', 'chars', 'length', 'count', 'ms']);
const CONTENT_WORDS: ReadonlySet<string> = new Set([
  'prompt', 'prompts', 'completion', 'completions', 'content', 'message', 'messages', 'text',
  'body', 'input', 'output', 'query',
]);
const KEY = /^[A-Za-z][A-Za-z0-9_.-]{0,63}(?![\s\S])/;
const ALIAS = /^~[A-Za-z0-9_-]{43}$/;
const NOT_AN_IDENTIFIER = /[\s\p{Cc}\p{Cf}\p{Cs}]/u;
const NOT_A_LABEL = /[\s@\p{Cc}\p{Cf}]/u;
// These keys have a fixed two-part vocabulary when they contain a space.
const COMPOUND_LABELS: ReadonlyMap<string, RegExp> = new Map([
  ['http.route', /^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE) \/[A-Za-z0-9_./:{}*~-]*(?![\s\S])/],
  ['db.operation', /^(?:select|insert|update|delete|replace|create|alter|drop) [a-z_][a-z0-9_.-]*(?![\s\S])/i],
]);
const REPORTED = Symbol.for('jini.observability.boundedAttributeDiagnostics');

function wordsOf(name: string): string[] {
  return name.replace(/([A-Z])([A-Z][a-z])/g, '$1_$2').replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase().split(/[_.-]+/);
}

function isConversation(words: readonly string[]): boolean {
  const id = words.at(-1);
  if (id !== 'id' && id !== 'identifier') return false;
  return words.some(word => word === 'conversation' || word === 'session' || word === 'chat' || word === 'thread');
}

function privateName(name: string, words: readonly string[], value: unknown): boolean {
  // This is the hostname of an outbound connection, used to identify the service on timing rows.
  if (name === 'server.address') return false;
  const measurement = typeof value === 'number' && CONTENT_MEASUREMENTS.has(words.at(-1) ?? '');
  return words.some(word => PRIVATE_WORDS.has(word) && !(measurement && CONTENT_WORDS.has(word)));
}

function labelLimit(name: string): number {
  // These opaque engine IDs join budget and agent records across their independently bounded writers.
  if (name === 'agent.run.id' || name === 'budget.run_id') return 4_096;
  return 128;
}

const EXTERNAL_NAME_LIMIT = 200;
// Keep built-in diagnostics exact even after external names fill their separate budget.
// Append names to preserve bit assignments across copies of the module.
const BUILTIN_NAMES: ReadonlyMap<string, bigint> = new Map([
  'agent.run.id', 'agent.run.status', 'budget.kept_bytes', 'budget.original_bytes', 'budget.run_id',
  'db.collection.name', 'db.operation', 'db.operation.name', 'db.query_count', 'db.query_time_ms',
  'db.sqlite.error_code', 'db.sqlite.extended_error_code', 'db.system', 'db.system.name', 'db.table',
  'dom_ready_ms', 'error.causes_cut', 'error.code', 'error.type', 'error_code', 'event_log.total',
  'exception.message', 'exception.stacktrace', 'exception.type', 'gen_ai.agent.name', 'gen_ai.conversation.id',
  'gen_ai.operation.name', 'gen_ai.usage.cost_usd', 'gen_ai.usage.input_tokens', 'gen_ai.usage.output_tokens',
  'guard.event_log_bytes', 'guard.heap_used_bytes', 'guard.largest_message_bytes', 'guard.open_chat_id',
  'guard.rss_bytes', 'guard.sample_count', 'http.method', 'http.request.id', 'http.request.method', 'http.request_id',
  'http.response.status_code', 'http.route', 'http.status_code', 'http.target', 'incident.id', 'kind',
  'load_ms', 'operation.failed', 'operation.kind', 'operation.name', 'operation.outcome',
  'route.duration_ms', 'route.from', 'route.to', 'server.address', 'server.port', 'server_wait_ms', 'surface',
  'tool.error_kind', 'tool.execution_id', 'tool.id', 'tool.operation_id', 'transfer_bytes', 'url.scheme', 'user.id',
].map((name, index) => [name, 1n << BigInt(index)]));

interface ReportedNames { builtins: bigint; external: Set<string>; overflow: boolean }
type DiagnosticRuntime = { [REPORTED]?: ReportedNames };

function unreportedName(state: ReportedNames, name: string): string | undefined {
  const bit = BUILTIN_NAMES.get(name);
  if (bit !== undefined) {
    if ((state.builtins & bit) !== 0n) return undefined;
    state.builtins |= bit;
    return name;
  }
  if (state.external.has(name)) return undefined;
  if (state.external.size < EXTERNAL_NAME_LIMIT) {
    state.external.add(name);
    return name;
  }
  if (state.overflow) return undefined;
  state.overflow = true;
  return '[more attribute names dropped]';
}

/** One attribute-name diagnostic across ports sharing the injected runtime. */
export function createTelemetryAttributeDiagnostic(runtime: object, warn: (name: string) => void): (name: string) => void {
  return name => {
    try {
      // All ports in one runtime share the diagnostic, including ports from separate copies of core.
      const names = (runtime as DiagnosticRuntime)[REPORTED] ??= { builtins: 0n, external: new Set<string>(), overflow: false };
      const next = unreportedName(names, KEY.test(name) ? name : '[invalid name]');
      if (next !== undefined) warn(next);
    } catch { /* Diagnostics are best effort. */ }
  };
}

/** The stable app scope input for the existing conversation alias, in browsers and on the server. */
export function telemetryAliasScope(app: string): string {
  return JSON.stringify(['jini.sqlite-trace.conversation.v1', app]);
}

/** Whether the value is in the namespace reserved for conversation aliases. */
export function isTelemetryAlias(value: string): boolean {
  return ALIAS.test(value);
}

type Alias = string | Promise<string | undefined>;

interface AttributeAdmission<T extends Alias> {
  alias: (raw: string) => T | undefined;
  mask: (text: string) => string;
  maskName?: (name: string) => string;
  onDrop?: (name: string) => void;
}

function protectedId<T extends Alias>(value: unknown, alias: AttributeAdmission<T>['alias']): T | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  if (typeof value === 'number' && !Number.isFinite(value)) return undefined;
  const id = String(value);
  return id.length > 0 && id.length <= 4_096 && !NOT_AN_IDENTIFIER.test(id) ? alias(id) : undefined;
}

function validLabel(name: string, value: string): boolean {
  if (value.length > labelLimit(name)) return false;
  // This exact field is an agent display name rather than an opaque label. Keep it to one
  // short line and exclude contact addresses, control characters, and directional formatting.
  if (name === 'gen_ai.agent.name') return !/[@\p{Cc}\p{Cf}\u2028\u2029]/u.test(value.replaceAll('\t', ''));
  if (value.includes(' ')) return COMPOUND_LABELS.get(name)?.test(value) === true;
  return !NOT_A_LABEL.test(value);
}

function valueOf<T extends Alias>(name: string, value: unknown, options: AttributeAdmission<T>): string | number | T | undefined {
  const words = wordsOf(name);
  if (isConversation(words)) return protectedId(value, options.alias);
  if (privateName(name, words, value)) return undefined;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string' || !validLabel(name, value)) return undefined;
  return options.mask(value);
}

/** The same attribute admission rules apply before browser delivery, server acceptance and saving.
 * Names and values are screened separately so one refused attribute never costs the record. */
export function admitTelemetryAttributes<T extends Alias>(
  attributes: Readonly<Record<string, unknown>>,
  options: AttributeAdmission<T>,
): Record<string, OperationAttributes[string] | T> {
  const result: Record<string, OperationAttributes[string] | T> = Object.create(null);
  const maskName = options.maskName ?? options.mask;
  for (const [name, value] of Object.entries(attributes)) {
    const named = KEY.test(name) && maskName(name) === name;
    const admitted = named ? valueOf(name, value, options) : undefined;
    if (admitted === undefined) options.onDrop?.(named ? name : '[invalid name]');
    else result[name] = admitted;
  }
  return result;
}

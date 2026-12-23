/**
 * The errors behind a thrown value: its `cause` chain and an `AggregateError`'s members. The saved
 * copy and every exporter walk them here, so `fetch failed` keeps its `ECONNREFUSED`. Nothing is
 * masked here; the caller masks what it keeps.
 */
const MAX_CHAIN_DEPTH = 5;
const MAX_MEMBERS = 10;
// Members multiply at every level, so the walk is bounded as a whole too.
const MAX_ENTRIES = 50;

export interface LinkedError {
  /** `''` for the thrown value itself, else `Caused by: ` or `Member 1: `. */
  readonly title: string;
  readonly error: unknown;
}

/** A property that is text, or `null`. A getter that throws reads as absent. */
export function textAt(value: unknown, key: string): string | null {
  const found = read(value, key);
  return typeof found === 'string' && found !== '' ? found : null;
}

function read(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  try { return Reflect.get(value, key); } catch { return undefined; }
}

function linked(error: unknown): LinkedError[] {
  const cause = read(error, 'cause');
  const members = read(error, 'errors');
  return [
    ...(cause === undefined || cause === null ? [] : [{ title: 'Caused by: ', error: cause }]),
    ...(Array.isArray(members) ? members.slice(0, MAX_MEMBERS) : [])
      .map((member: unknown, index) => ({ title: `Member ${index + 1}: `, error: member })),
  ];
}

function walk(link: LinkedError, depth: number, seen: Set<unknown>): LinkedError[] {
  if (depth > MAX_CHAIN_DEPTH || seen.size >= MAX_ENTRIES || seen.has(link.error)) return [];
  seen.add(link.error);
  return [link, ...linked(link.error).flatMap(next => walk(next, depth + 1, seen))];
}

/** The thrown value first, then what it was caused by, depth first. A cycle is visited once. */
export function errorChain({ error }: { error: unknown }): LinkedError[] {
  return walk({ title: '', error }, 0, new Set());
}

/** What names a failure that says nothing: its name and code. */
function label(error: unknown): string {
  const code = textAt(error, 'code');
  return `${textAt(error, 'name') ?? 'Error'}${code === null ? '' : ` [${code}]`}`;
}

function messageOf(error: unknown): string {
  if (typeof error !== 'object') return String(error);
  return textAt(error, 'message') ?? label(error);
}

function traceOf(error: unknown): string {
  if (typeof error !== 'object') return String(error);
  const stack = textAt(error, 'stack');
  const message = textAt(error, 'message');
  // Most stacks open with the message; where one does not, the message goes above it.
  if (stack !== null && message !== null && stack.includes(message)) return stack;
  const head = message === null ? label(error) : `${label(error)}: ${message}`;
  return stack === null ? head : `${head}\n${stack}`;
}

/** The causes' messages, one line each, or `null` when there are none. */
export function thrownCauses({ error }: { error: unknown }): string | null {
  const causes = errorChain({ error }).slice(1).map(link => `${link.title}${messageOf(link.error)}`);
  return causes.length === 0 ? null : causes.join('\n');
}

/** The thrown value's message followed by its causes'. A thrown string is its own message. */
export function thrownMessages({ error }: { error: unknown }): string | null {
  const own = typeof error === 'string' ? error || null : textAt(error, 'message');
  const causes = thrownCauses({ error });
  return causes === null ? own : `${own ?? label(error)}\n${causes}`;
}

/** The thrown value's stack followed by each cause under its title, or `null` with neither. */
export function thrownStack({ error }: { error: unknown }): string | null {
  const causes = errorChain({ error }).slice(1).map(link => `${link.title}${traceOf(link.error)}`);
  const stack = textAt(error, 'stack');
  const parts = stack === null ? causes : [stack, ...causes];
  return parts.length === 0 ? null : parts.join('\n');
}

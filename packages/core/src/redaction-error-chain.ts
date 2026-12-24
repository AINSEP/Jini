/**
 * The errors behind a thrown value: its `cause` chain and an `AggregateError`'s members. The saved
 * copy and every exporter walk them here, so `fetch failed` keeps its `ECONNREFUSED`. The caller
 * masks what it keeps, with one exception made here: an error's name can be assigned any text, which
 * masking would let through, so it is written only when it is a safe name, as the error type is.
 */
import { exportSafeName } from './redaction-safe-name.js';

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
  const code = exportSafeName(textAt(error, 'code'));
  return `${exportSafeName(textAt(error, 'name')) ?? 'Error'}${code === undefined ? '' : ` [${code}]`}`;
}

// A line that is a stack frame, as V8 or as Firefox and Safari write one.
const FRAME_LINE = /^(?:\s+at |\S*@\S*:\d+:\d+$)/;
// What may follow the name a stack opens with.
const AFTER_NAME = /^(?:$|\n|: | \[)/;
// What a stack holds between a name and its message: ` [CODE]`, then `: `.
const NAME_TAIL = /(?: \[[A-Za-z0-9_.:-]{1,64}\])?(?:: )?$/;

/** The words a stack opens with, up to where the error's name ends; `''` when it opens with none. */
function openingWords(stack: string, error: unknown): string {
  const name = textAt(error, 'name');
  if (name !== null && stack.startsWith(name) && AFTER_NAME.test(stack.slice(name.length))) return name;
  const message = textAt(error, 'message');
  // The message counts only after `: `, so one that also occurs inside a name cannot cut it short.
  const colonBefore = message === null ? -1 : stack.indexOf(`: ${message}`);
  if (colonBefore !== -1) return stack.slice(0, colonBefore + 2);
  // A stack written before the name or message changed, or written by hand.
  const [line = ''] = stack.split('\n', 1);
  const colon = line.indexOf(': ');
  return FRAME_LINE.test(line) ? '' : line.slice(0, colon === -1 ? line.length : colon);
}

/** A thrown value's own stack, or `null`. Where it opens with anything but a safe name, `Error` is
 * written there instead. Masks nothing else. */
export function thrownOwnStack({ error }: { error: unknown }): string | null {
  const stack = textAt(error, 'stack');
  if (stack === null) return null;
  const opening = openingWords(stack, error);
  const name = opening.replace(NAME_TAIL, '');
  if (name === '' || exportSafeName(name) !== undefined) return stack;
  return `Error${opening.endsWith(': ') ? ': ' : ''}${stack.slice(opening.length)}`;
}

function messageOf(error: unknown): string {
  if (typeof error !== 'object') return String(error);
  return textAt(error, 'message') ?? label(error);
}

function traceOf(error: unknown): string {
  if (typeof error !== 'object') return String(error);
  const stack = thrownOwnStack({ error });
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
  const stack = thrownOwnStack({ error });
  const parts = stack === null ? causes : [stack, ...causes];
  return parts.length === 0 ? null : parts.join('\n');
}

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

function read(value: unknown, key: PropertyKey): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  try { return Reflect.get(value, key); } catch { return undefined; }
}

const privateCause = Symbol.for('@jini-ai/core/private-cause');

/** Keep the original parser or transport error in memory when its message can quote private input.
 * Only the diagnostic walk substitutes a view without the message. */
export function withPrivateCause<T extends Error>({ error, cause }: { error: T; cause: unknown }): T {
  Object.defineProperties(error, {
    cause: { value: cause, configurable: true, writable: true },
    [privateCause]: { value: true },
  });
  return error;
}

function privateEvidence(cause: unknown) {
  const name = exportSafeName(textAt(cause, 'name')) ?? 'Error';
  const code = read(cause, 'code');
  const stack = textAt(cause, 'stack') ?? '';
  const message = textAt(cause, 'message') ?? '';
  const start = stack.indexOf(message);
  const rest = start < 0 ? '' : stack.slice(start + message.length, start + message.length + 8192);
  return { name, code: typeof code === 'number' ? code : exportSafeName(textAt(cause, 'code')),
    stack: [name, ...lastFrames(name + rest).slice(0, 5)].join('\n') };
}

function linked(error: unknown): LinkedError[] {
  const cause = read(error, 'cause');
  const members = read(error, 'errors');
  return [
    ...(cause === undefined || cause === null ? [] : [{ title: 'Caused by: ', error: read(error, privateCause) ? privateEvidence(cause) : cause }]),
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

// A stack frame with its location, as V8 writes one and as Firefox and Safari do.
const V8_FRAME = /^\s+at (?:.*\((?:.*:\d+:\d+|.*:0x[0-9a-f]+|<anonymous>|native|index \d+)\)|.*:\d+:\d+|.*:0x[0-9a-f]+)$/;
const GECKO_FRAME = /^(?:(?:global code|module code|eval code|\S*)@(?:\S.*:\d+:\d+|\[native code\])|\[native code\])$/;
// How a frame starts, for one that a length limit cut.
const FRAME_START = /^(?:\s+at |\S*@)/;
// The start of a frame line under a V8 header.
const V8_START = /^\s+at /;
// What may stand ahead of the message: a name, then at most a ` [CODE]`.
const HEADER = /^(\S+)(?: \[(\S+)\])?$/;
const MAX_FRAME = 4_096;

function isFrame(line: string): boolean {
  return line.length <= MAX_FRAME && (V8_FRAME.test(line) || GECKO_FRAME.test(line));
}

/** Full frames only, of which a length limit may have cut the last. */
function allFrames(lines: string[]): boolean {
  return lines.every((line, index) => isFrame(line) || (index > 0 && index === lines.length - 1 && FRAME_START.test(line)));
}

function isSafeHeader(header: string): boolean {
  const [, name, code] = HEADER.exec(header) ?? [];
  return exportSafeName(name) !== undefined && (code === undefined || exportSafeName(code) !== undefined);
}

/** A safe name on its own line with only frames under it: nothing else says where a name ends. */
function isNameThenFrames(stack: string): boolean {
  const [header = '', ...frames] = stack.trimEnd().split('\n');
  return isSafeHeader(header) && allFrames(frames);
}

/** Whether the stack opens as V8 writes it: a safe name, then the current message, then the frames.
 * The name may be an earlier one, as where a constructor sets it after the stack was taken. */
function opensAsWritten(stack: string, message: string | null): boolean {
  if (message === null) return isNameThenFrames(stack);
  const colon = stack.indexOf(`: ${message}`);
  if (colon === -1 || !isSafeHeader(stack.slice(0, colon))) return false;
  const after = stack.slice(colon + 2 + message.length);
  if (after !== '' && !after.startsWith('\n') && !message.endsWith('\n')) return false;
  const [next = ''] = after.replace(/^\n+/, '').split('\n', 1);
  return next === '' || V8_START.test(next);
}

/** The last unbroken run of frames. None where it reaches the top: V8 opens a stack with the error's
 * name, so a run with nothing above it may begin with a name shaped like a frame. */
function lastFrames(stack: string): string[] {
  const lines = stack.trimEnd().split('\n');
  const last = lines[lines.length - 1] ?? '';
  const end = !isFrame(last) && FRAME_START.test(last) ? lines.length - 1 : lines.length;
  let start = end;
  while (start > 0 && isFrame(lines[start - 1] ?? '')) start -= 1;
  return start === 0 || start === end ? [] : lines.slice(start);
}

/** Frames with no header, as Firefox and Safari write a stack. */
function isFramesOnly(stack: string): boolean {
  const lines = stack.trimEnd().split('\n');
  return GECKO_FRAME.test(lines[0] ?? '') && allFrames(lines);
}

/** A thrown value's own stack, or `null`. A stack that does not open as expected is not searched for
 * where its name ends: only its last run of frames is kept, under `Error` and, where the stack held
 * it, the current message. Masks nothing else. */
export function thrownOwnStack({ error }: { error: unknown }): string | null {
  const stack = textAt(error, 'stack');
  if (stack === null) return null;
  const message = textAt(error, 'message');
  if (isFramesOnly(stack) || opensAsWritten(stack, message)) return stack;
  const header = message !== null && stack.includes(`: ${message}`) ? `Error: ${message}` : 'Error';
  return [header, ...lastFrames(stack)].join('\n');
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

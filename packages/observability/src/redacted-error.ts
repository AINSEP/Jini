import { programOutcome, type ProgramOutcome } from "@jini-ai/core/errors/group";
import { redactSecrets, type SecretRedactionPattern } from "@jini-ai/core/redaction";

export interface ErrorRedactionOptions {
  exactSecrets?: readonly string[] | undefined;
  extraPatterns?: readonly SecretRedactionPattern[] | undefined;
}
const redact = (text: string, { exactSecrets, extraPatterns }: ErrorRedactionOptions): string =>
  redactSecrets({ input: text }, { ...(exactSecrets ? { exactSecrets } : {}), ...(extraPatterns ? { extraPatterns } : {}) });

const MAX_DEPTH = 5;
const MAX_MEMBERS = 10;
const MAX_ENTRIES = 50;
const UNREADABLE = Symbol("unreadable error property");

function read(value: object, key: PropertyKey): unknown {
  try { return Reflect.get(value, key); } catch { return UNREADABLE; }
}

function isError(value: unknown): value is Error {
  try { return value instanceof Error; } catch { return false; }
}

function array(value: unknown): readonly unknown[] | undefined {
  try { return Array.isArray(value) ? value : undefined; } catch { return undefined; }
}

function mask(value: unknown, options: ErrorRedactionOptions): string | undefined {
  return typeof value === "string" ? redact(value, options) : undefined;
}

/** The reporter's error shape. Other custom fields are omitted on the error and every linked error. */
interface ReporterError extends Error, ProgramOutcome {
  readonly code?: string | number;
  readonly cause?: ReporterError;
  readonly errors?: readonly ReporterError[];
}

interface Walk {
  readonly options: ErrorRedactionOptions;
  readonly seen: WeakSet<object>;
  left: number;
}

function membersOf(members: readonly unknown[], depth: number, walk: Walk): ReporterError[] {
  const length = read(members, "length");
  if (typeof length !== "number") return [];
  const copies: ReporterError[] = [];
  for (let index = 0; index < Math.min(length, MAX_MEMBERS); index++) {
    const copy = visit(read(members, index), depth, walk);
    if (copy !== undefined) copies.push(copy);
  }
  return copies;
}

function prototypeOf(error: object): object | null {
  try { return Reflect.getPrototypeOf(error); } catch { return null; }
}

function className(error: object): unknown {
  const name = read(error, "name");
  if (name !== "Error") return name;
  const prototype = prototypeOf(error);
  const ctor = prototype === null ? undefined : read(prototype, "constructor");
  return typeof ctor === "function" ? read(ctor, "name") : name;
}

function alreadySafe(error: object, depth: number, links: readonly unknown[], fields: readonly unknown[], masked: readonly unknown[]): boolean {
  // Preserve the identity of a plain root Error when it already has only standard data.
  try {
    return depth === 0 && prototypeOf(error) === Error.prototype && links.every(link => link === undefined)
      && Reflect.ownKeys(error).every(key => key === "stack" || key === "message")
      && fields.every((value, index) => value === masked[index]);
  } catch { return false; }
}

function copyError(error: object, depth: number, walk: Walk): ReporterError {
  const name = className(error);
  const message = read(error, "message");
  const stack = read(error, "stack");
  const cause = read(error, "cause");
  const members = read(error, "errors");
  const code = read(error, "code");
  const safeName = mask(name, walk.options);
  const safeMessage = mask(message, walk.options);
  const safeStack = mask(stack, walk.options);
  const safeCode = typeof code === "number" ? code : mask(code, walk.options);
  if (alreadySafe(error, depth, [cause, members], [name, message, stack, code], [safeName, safeMessage, safeStack, safeCode])) {
    return error as ReporterError;
  }
  const linked = array(members);
  const copy = (linked === undefined ? new Error(safeMessage)
    : new AggregateError(membersOf(linked, depth + 1, walk), safeMessage)) as ReporterError;
  Object.defineProperty(copy, "name", { value: safeName ?? "Error", writable: true, configurable: true });
  if (safeStack === undefined) delete copy.stack;
  else copy.stack = safeStack;
  if (safeCode !== undefined) Object.defineProperty(copy, "code", { value: safeCode });
  const { stderr, ...exit } = programOutcome({ error });
  for (const [field, value] of Object.entries({ ...exit, stderr: mask(stderr, walk.options) })) {
    if (value !== undefined) Object.defineProperty(copy, field, { value });
  }
  const safeCause = visit(cause, depth + 1, walk);
  if (safeCause !== undefined) Object.defineProperty(copy, "cause", { value: safeCause });
  return copy;
}

function visit(error: unknown, depth: number, walk: Walk): ReporterError | undefined {
  if (error === undefined || error === UNREADABLE || depth > MAX_DEPTH || walk.left === 0) return undefined;
  walk.left--;
  if (isError(error)) return visitObject(error, depth, walk);
  if (depth !== 0 && isObject(error)) return visitObject(error, depth, walk);
  const copy = new Error(mask(error, walk.options) ?? `non-Error thrown: ${typeof error}`) as ReporterError;
  // A non-Error had no stack of its own; this generated stack would point at the reporter.
  delete copy.stack;
  return copy;
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}

function visitObject(error: object, depth: number, walk: Walk): ReporterError | undefined {
  if (walk.seen.has(error)) return undefined;
  walk.seen.add(error);
  return copyError(error, depth, walk);
}

/**
 * A copy of `error` with its message and stack redacted, or the original when nothing needed
 * redacting on a plain Error that already has the safe shape. Non-Error throws become an Error.
 * `exactSecrets` (e.g. the credential a failing call used) are blanked even without a known shape;
 * `extraPatterns` are host-owned credential shapes (a product's own key format) Jini cannot know.
 * Causes and aggregate members are masked too, within fixed bounds; an error that links any is
 * always copied. The name, message, stack, code, linked errors and a failed program's stderr, exit
 * code and signal form the reporter's shape. Other custom fields are left out of the root and linked errors.
 * Use `safeErrorSummary` for a bounded projection of an arbitrary thrown value.
 * @complexity O(n) in message + stack length.
 */
export function redactedError({ error }: { error: unknown }, options: ErrorRedactionOptions = {}): Error {
  return visit(error, 0, { options, seen: new WeakSet(), left: MAX_ENTRIES })
    ?? new Error(`non-Error thrown: ${typeof error}`);
}

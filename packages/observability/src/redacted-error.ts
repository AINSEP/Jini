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

interface Walk {
  readonly options: ErrorRedactionOptions;
  readonly seen: WeakSet<object>;
  left: number;
}

function membersOf(members: readonly unknown[], depth: number, walk: Walk): Error[] {
  const length = read(members, "length");
  if (typeof length !== "number") return [];
  const copies: Error[] = [];
  for (let index = 0; index < Math.min(length, MAX_MEMBERS); index++) {
    const copy = visit(read(members, index), depth, walk);
    if (copy !== undefined) copies.push(copy);
  }
  return copies;
}

function unchanged(original: Error | undefined, links: readonly unknown[], fields: readonly unknown[], masked: readonly unknown[]): original is Error {
  return original !== undefined && links.every(link => link === undefined)
    && fields.every((value, index) => value === masked[index]);
}

function copyError(error: object, depth: number, walk: Walk, original?: Error): Error {
  const name = read(error, "name");
  const message = read(error, "message");
  const stack = read(error, "stack");
  const cause = read(error, "cause");
  const members = read(error, "errors");
  const code = read(error, "code");
  const safeName = mask(name, walk.options);
  const safeMessage = mask(message, walk.options);
  const safeStack = mask(stack, walk.options);
  const safeCode = typeof code === "number" ? code : mask(code, walk.options);
  if (unchanged(original, [cause, members], [name, message, stack, code], [safeName, safeMessage, safeStack, safeCode])) return original;
  const linked = array(members);
  const copy = linked === undefined ? new Error(safeMessage)
    : new AggregateError(membersOf(linked, depth + 1, walk), safeMessage);
  copy.name = safeName ?? "Error";
  if (safeStack === undefined) delete copy.stack;
  else copy.stack = safeStack;
  if (safeCode !== undefined) Object.defineProperty(copy, "code", { value: safeCode });
  const safeCause = visit(cause, depth + 1, walk);
  if (safeCause !== undefined) Object.defineProperty(copy, "cause", { value: safeCause });
  return copy;
}

function visit(error: unknown, depth: number, walk: Walk): Error | undefined {
  if (error === undefined || error === UNREADABLE || depth > MAX_DEPTH || walk.left === 0) return undefined;
  walk.left--;
  const original = isError(error) ? error : undefined;
  if (original !== undefined) return visitObject(original, depth, walk, original);
  if (depth !== 0 && isObject(error)) return visitObject(error, depth, walk);
  return new Error(mask(error, walk.options) ?? `non-Error thrown: ${typeof error}`);
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}

function visitObject(error: object, depth: number, walk: Walk, original?: Error): Error | undefined {
  if (walk.seen.has(error)) return undefined;
  walk.seen.add(error);
  return copyError(error, depth, walk, original);
}

/**
 * A copy of `error` with its message and stack redacted, or the original when nothing needed
 * redacting (so identity survives for callers that compare). Non-Error throws become an Error.
 * `exactSecrets` (e.g. the credential a failing call used) are blanked even without a known shape;
 * `extraPatterns` are host-owned credential shapes (a product's own key format) Jini cannot know.
 * Causes and aggregate members are masked too, within fixed bounds; an error that links any is
 * always copied. Only the name, message, stack, code and linked errors are carried into a copy.
 * The helper preserves identity and leaves causes and custom fields as-is on the original.
 * Use `safeErrorSummary` for a bounded projection of an arbitrary thrown value.
 * @complexity O(n) in message + stack length.
 */
export function redactedError({ error }: { error: unknown }, options: ErrorRedactionOptions = {}): Error {
  return visit(error, 0, { options, seen: new WeakSet(), left: MAX_ENTRIES })
    ?? new Error(`non-Error thrown: ${typeof error}`);
}

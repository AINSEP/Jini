/**
 * @file What a generic tool row names as its target — pure, so `ToolCard.tsx`'s `ToolRowHead` only
 * draws it. Moved out of `ToolCard.tsx` (11-01) when the target learned to read the result too.
 */

/** Argument keys that name *what* a call acted on, best first: an element handle or page, then a human title/name/slug, then a path or query, then an id. */
const SUMMARY_KEYS = ['element', 'page', 'handle', 'title', 'name', 'slug', 'file_path', 'path', 'pattern', 'url', 'query', 'command', 'toolId', 'pluginId', 'id'];

/** Result fields that name a record for a person — what a write or read returns about its target. */
const RESULT_NAME_KEYS = ['title', 'name', 'slug'];

/** Argument keys that say what *kind* of thing a call acted on — the last-resort target. */
const KIND_KEYS = ['kind', 'entityType', 'type', 'collection'];

/** A UUID or a long bare hex id: meaningless to a person, so never shown as a row's target. */
const OPAQUE_ID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,})$/i;

function readable(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && !OPAQUE_ID.test(value);
}

function firstReadable(obj: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (readable(value)) return value;
  }
  return undefined;
}

/** Failure metadata describes the error, never the acted-on record. @complexity O(1). */
function isErrorResult(obj: Record<string, unknown>): boolean {
  const hasError = obj.error != null && obj.error !== false;
  const failedStatus = obj.status === 'failed' || obj.status === 'error';
  return hasError || failedStatus || obj.isError === true || obj.success === false;
}

/**
 * The record name a JSON tool result carries — at its top level or one object level down
 * (`{ post: { title } }`). `undefined` for failures, non-JSON text or a result with no name field.
 *
 * @complexity O(n + k) for content length n and top-level key count k; one `JSON.parse`.
 */
function resultName(content: string | undefined): string | undefined {
  if (!content || !content.trimStart().startsWith('{')) return undefined;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(content);
  } catch {
    return undefined;
  }
  // A successful JSON parse of text starting with `{` always produces an object.
  const obj = parsed;
  if (isErrorResult(obj)) return undefined;
  // The nested level gets the same error check: `{ result: { error, name: 'NotFoundError' } }` is still a failure.
  const nested = Object.values(obj).filter((v): v is Record<string, unknown> => v != null && typeof v === 'object' && !Array.isArray(v) && !isErrorResult(v as Record<string, unknown>));
  return firstReadable(obj, RESULT_NAME_KEYS) ?? nested.map((v) => firstReadable(v, RESULT_NAME_KEYS)).find(Boolean);
}

/** A batch member's own target, including its read window so separate sections stay distinguishable. O(k). */
function memberTarget({ first }: { first: unknown }, _options = {}): string | undefined {
  if (readable(first)) return first;
  if (first == null || typeof first !== 'object') return undefined;
  const member = first as Record<string, unknown>;
  // Batch envelopes keep pagination on each member; the outer call has no offset to display.
  return targetAtOffset({ target: firstReadable(member, SUMMARY_KEYS), offset: member.offset, limit: member.limit });
}

/** A shallow batch target, independent of CLI and collection key. No document-body traversal.
 * O(k) in the envelope and first member's key counts; never scans or serializes all members.
 */
function batchTarget(input: unknown): string | undefined {
  const members = Array.isArray(input) ? input : Object.values(input as Record<string, unknown>).find(Array.isArray);
  if (!members?.length) return undefined;
  const target = memberTarget({ first: members[0] });
  if (!target) return `${members.length} ${members.length === 1 ? 'item' : 'items'}`;
  return members.length === 1 ? target : `${target} +${members.length - 1}`;
}

/** A string argument names a target unless it is JSON: a saved argument string can hold the whole call. */
function stringTarget(input: string): string | undefined {
  return readable(input) && !/^\s*[[{]/.test(input) ? input : undefined;
}

/**
 * What a tool row names as its target, for a person, best first: an argument that names it (see
 * {@link SUMMARY_KEYS}: handle, title, slug, path, query…), the name the result returned, a shallow
 * batch summary (after the result name, so an incidental array argument like `tags` never hides the
 * record a single-record call returned), the record's kind ("post"), then any other readable string argument. Never the JSON of the whole
 * object — that read as raw machine output in the head (`{"id":"30127d…","kind":"post",…`); the
 * full arguments are in the expanded detail — and never an opaque id (owner bug 11-01: "Content
 * Post Update 30127d31-…"). `undefined` when nothing reads as a target.
 *
 * @complexity O(k) in the argument and result key counts; one `JSON.parse` of the result.
 */
export function toolRowTarget({ input, resultContent }: { input: unknown; resultContent?: string | undefined }): string | undefined {
  if (typeof input === 'string') return stringTarget(input);
  if (input != null && typeof input !== 'object') return String(input);
  const args = (input ?? {}) as Record<string, unknown>;
  const named = firstReadable(args, SUMMARY_KEYS) ?? resultName(resultContent);
  const target = named ?? batchTarget(args) ?? firstReadable(args, KIND_KEYS) ?? Object.values(args).find(readable);
  return targetAtOffset({ target, offset: args.offset, limit: args.limit });
}


/** A valid window bound is a safe non-negative integer; anything else is ignored rather than shown. */
function windowBound({ label, value }: { label: string; value: unknown }): string | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? `${label} ${value}` : undefined;
}

/** Preserve absent/invalid offsets; explicit zero still distinguishes a first-page read. Limits follow the same rule.
 * The read window (offset and/or limit) is appended so two reads of one file stay distinguishable.
 */
export function targetAtOffset({ target, offset, limit }: { target: string | undefined; offset: unknown; limit?: unknown }, _options = {}): string | undefined {
  if (!target) return target;
  const window = [windowBound({ label: 'offset', value: offset }), windowBound({ label: 'limit', value: limit })].filter(Boolean);
  return window.length > 0 ? `${target} (${window.join(', ')})` : target;
}

/**
 * A failed result as a person can read it on a collapsed row. Text comes back unchanged. A JSON
 * envelope gives its own message, or `undefined` when it has none; the expanded detail keeps it whole.
 * @complexity O(n) in the content length.
 */
export function readableFailure({ content }: { content: string }, _options = {}): string | undefined {
  if (!/^\s*[[{]/.test(content)) return content;
  let parsed: { error?: unknown; message?: unknown } | null;
  try {
    parsed = JSON.parse(content) as { error?: unknown; message?: unknown } | null;
  } catch {
    // Bracketed log lines and cut-off text are not an envelope.
    return content;
  }
  const error = parsed?.error as { message?: unknown } | string | undefined;
  return [typeof error === 'string' ? error : error?.message, parsed?.message]
    .find((value): value is string => typeof value === 'string' && value !== '');
}

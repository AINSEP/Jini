/**
 * @file The one cursor contract for capped lists (refactor pattern "lists cut off at a limit",
 * 2026-11-13).
 *
 * Why it exists: list calls with a limit and no cursor (members 100, newsletter 100, other-site keys
 * 50, visitor assistant 20) returned the first N rows and said nothing, so the admin screen and the
 * assistant both believed they had everything. Forms submissions, trash, comments and the admin
 * entity list already page as `{ items, nextCursor }` over a keyset; this module is that contract
 * once, generic over the sort key, so every remaining list applies the same shape.
 *
 * Contract: request `{ limit?, cursor? }`; response `{ items, nextCursor }` where `nextCursor` is
 * `null` on the last page. The cursor is opaque and carries the POSITION (sort values + id), never a
 * row id to look up, so a page still resumes after the row it ended on is deleted. Forward-only.
 *
 * Storage- and server-neutral: a repo over-fetches `limit + 1` rows in its own query language and
 * hands them to {@link pageFromOverfetch}.
 */
import { ToolInputError } from './tool-input-errors.js';

/** One page of a list. `nextCursor === null` means there is nothing after these items. */
export interface ListPage<T> {
  readonly items: readonly T[];
  readonly nextCursor: string | null;
}

/** A keyset position: the row's sort values, ending with its unique id as the tie-breaker. */
export type ListPosition = readonly (string | number)[];

/** The type of each position component, sort keys then id. Given by the caller, never learned from a row. */
export type ListPositionShape = readonly ('string' | 'number')[];

/** Hard ceiling when a caller names none — big enough for any screen, small enough for one response. */
export const DEFAULT_MAX_LIST_LIMIT = 200;

/** Default page size when a caller names none. */
export const DEFAULT_LIST_LIMIT = 50;

function toBase64Url(text: string): string {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): string {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

/**
 * Builds the opaque cursor for the row a page ended on.
 * @complexity O(position size).
 */
export function encodeListCursor(required: { position: ListPosition }, optional: { list?: string } = {}): string {
  const { list } = optional;
  return toBase64Url(JSON.stringify(list === undefined ? required.position : { list, position: required.position }));
}

/**
 * Reads a cursor {@link encodeListCursor} built. Refuses anything else instead of restarting from the
 * first page — a silently restarted scan repeats rows forever.
 *
 * @param required.shape - The type of each value in the position (sort keys + id).
 * @throws {ToolInputError} `invalid cursor` (a 400 on HTTP, a correctable input error for a tool).
 * @complexity O(cursor length).
 */
export function decodeListCursor(required: { cursor: string; shape: ListPositionShape }, optional: { list?: string } = {}): ListPosition {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fromBase64Url(required.cursor));
  } catch {
    // Decode failures share the shape guard's refusal; neither restarts the scan.
    parsed = undefined;
  }
  parsed = positionForList(parsed, optional.list);
  if (
    !Array.isArray(parsed) ||
    parsed.length !== required.shape.length ||
    !parsed.every((value, index) => required.shape[index] === 'number' ? typeof value === 'number' && Number.isFinite(value) : typeof value === 'string')
  ) {
    throw new ToolInputError({ message: 'invalid cursor: pass the nextCursor value from the previous page unchanged' });
  }
  return parsed as ListPosition;
}

/** Old cursors have only a position. Accept them so an in-progress scan survives an upgrade. */
function positionForList(value: unknown, list: string | undefined): unknown {
  if (Array.isArray(value)) return value;
  if (list === undefined || value === null || typeof value !== 'object') return undefined;
  const envelope = value as { list?: unknown; position?: unknown };
  return envelope.list === list ? envelope.position : undefined;
}

/**
 * Reads `{ limit, cursor }` off an untrusted request (query string or tool input). An absent limit
 * becomes the default; a limit above the ceiling is clamped (a caller asking for "everything" gets
 * the most one page holds plus a cursor, never an error); anything malformed is refused.
 *
 * @throws {ToolInputError} for a non-integer/non-positive limit or a non-string cursor.
 * @complexity O(1).
 */
export function parseListPageRequest(
  required: { value: { limit?: unknown; cursor?: unknown } },
  optional: { defaultLimit?: number; maxLimit?: number } = {},
): { limit: number; cursor: string | null } {
  const maxLimit = optional.maxLimit ?? DEFAULT_MAX_LIST_LIMIT;
  const defaultLimit = Math.min(optional.defaultLimit ?? DEFAULT_LIST_LIMIT, maxLimit);
  const rawLimit = readRawLimit({ limit: required.value.limit });
  const rawCursor = readRawCursor({ cursor: required.value.cursor });
  return { limit: Math.min(rawLimit ?? defaultLimit, maxLimit), cursor: rawCursor };
}

/** A digit-only string limit is coerced; anything that is not a positive safe integer is refused. */
function readRawLimit({ limit }: { limit: unknown }, _optional = {}): number | undefined {
  const rawLimit = typeof limit === 'string' && /^\d+$/.test(limit) ? Number(limit) : limit;
  if (rawLimit !== undefined && (typeof rawLimit !== 'number' || !Number.isSafeInteger(rawLimit) || rawLimit < 1)) {
    throw new ToolInputError({ message: "'limit' must be a whole number of at least 1" });
  }
  return rawLimit;
}

/** A cursor is absent (undefined/null) or a non-empty string; anything else is refused. */
function readRawCursor({ cursor }: { cursor: unknown }, _optional = {}): string | null {
  if (cursor !== undefined && cursor !== null && (typeof cursor !== 'string' || cursor.length === 0)) {
    throw new ToolInputError({ message: "'cursor' must be the nextCursor string from the previous page" });
  }
  return cursor ?? null;
}

/** Also cuts a page by output size. */
export interface ListPageByteBudget<T = unknown> {
  /**
   * Most UTF-8 bytes of serialised (JSON) rows in one page; separators and the envelope are not
   * counted. Only whole rows are returned. A single row larger than this is returned alone rather
   * than refused, so a scan always moves on.
   */
  readonly maxBytes?: number | undefined;
  /** Measure an individual row in the output format. Defaults to UTF-8 bytes of JSON. */
  readonly measureRow?: ((row: T) => number) | undefined;
  /** Stable identifier for the list that issues and reads this cursor. */
  readonly list?: string;
}

/** How many of the rows fit the budget; at least one when there is one. */
function rowsWithinBytes<T>({ rows, maxBytes, measureRow }: {
  rows: readonly T[]; maxBytes: number; measureRow: ListPageByteBudget<T>['measureRow'];
}): number {
  const encoder = new TextEncoder();
  const sizeOf = measureRow ?? ((row: T) => encoder.encode(JSON.stringify(row)).length);
  let used = 0;
  let count = 0;
  for (const row of rows) {
    const size = sizeOf(row);
    if (!Number.isFinite(size) || size < 0) throw new RangeError('List row size must be finite and nonnegative');
    used += size;
    if (count > 0 && used > maxBytes) break;
    count += 1;
  }
  return count;
}

/**
 * Cuts a page from a query that fetched `limit + 1` rows in keyset order. The extra row only proves
 * more exist; it is never returned.
 *
 * @complexity O(limit), plus the serialised size of the page when `maxBytes` is given.
 */
export function pageFromOverfetch<T>(
  required: { rows: readonly T[]; limit: number; positionOf: (row: T) => ListPosition },
  optional: ListPageByteBudget<T> = {},
): ListPage<T> {
  const { maxBytes, measureRow } = optional;
  const counted = required.rows.slice(0, required.limit);
  const items = maxBytes === undefined ? counted : counted.slice(0, rowsWithinBytes({ rows: counted, maxBytes, measureRow }));
  const last = items[items.length - 1];
  const hasMore = required.rows.length > items.length;
  return { items, nextCursor: hasMore && last !== undefined ? encodeListCursor({ position: required.positionOf(last) }, optional) : null };
}

function comparePositions(left: ListPosition, right: ListPosition): number {
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === b) continue;
    return compareUnequal(a, b);
  }
  return 0;
}

/** Orders two unequal position parts: numerically when both are numbers, else by string. */
function compareUnequal(a: ListPosition[number] | undefined, b: ListPosition[number] | undefined): number {
  if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : 1;
  return String(a) < String(b) ? -1 : 1;
}

/**
 * The in-memory twin of a keyset query: sorts by position, keeps rows strictly after the cursor, and
 * cuts a page — so a memory repo and its SQL sibling answer the same contract test identically.
 * Ascending order only; a descending list negates or reverses its sort key in `positionOf`.
 *
 * @complexity O(n log n).
 */
export function pageFromArray<T>(
  required: { rows: readonly T[]; limit: number; cursor: string | null; positionOf: (row: T) => ListPosition; shape: ListPositionShape },
  optional: ListPageByteBudget<T> = {},
): ListPage<T> {
  // The shape comes from the caller, never from a row, so an empty list still validates the cursor.
  const marker = required.cursor === null ? null : decodeListCursor({ cursor: required.cursor, shape: required.shape }, optional);
  const sorted = [...required.rows].sort((a, b) => comparePositions(required.positionOf(a), required.positionOf(b)));
  const after = marker === null ? sorted : sorted.filter((row) => comparePositions(required.positionOf(row), marker) > 0);
  return pageFromOverfetch({ rows: after.slice(0, required.limit + 1), limit: required.limit, positionOf: required.positionOf }, optional);
}

/**
 * What an assistant tool returns for a page: the items, the cursor, and — only when more exist — a
 * plain sentence telling the model the list is NOT complete and exactly how to continue. Without
 * that sentence a model reads 100 rows as "all members".
 *
 * @complexity O(1).
 */
export function listPageForModel<T>(
  required: { page: ListPage<T>; toolId: string },
  _optional: Record<string, never> = {},
): { items: readonly T[]; nextCursor: string | null; more?: string } {
  const { page } = required;
  if (page.nextCursor === null) return { items: page.items, nextCursor: null };
  return {
    items: page.items,
    nextCursor: page.nextCursor,
    more:
      `This is NOT the full list: ${page.items.length} shown and more exist. ` +
      `To see the rest, call ${required.toolId} again with the same filters and cursor set to nextCursor. ` +
      'Do not tell the person this is everything.',
  };
}

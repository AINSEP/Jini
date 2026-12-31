import { OfficeError } from './errors.js';
import type { Page, PageQuery, Versioned } from './storage-contracts.js';

export function snapshot<T>(value: T): T {
  try {
    return structuredClone(value);
  } catch (cause) {
    throw new OfficeError('invalid-data', 'Office data must be structured-cloneable.', { cause });
  }
}

export function requireRow<Row, Ref extends string>(
  ref: Ref, current: Versioned<Row, Ref> | undefined,
): Versioned<Row, Ref> {
  // Mutations and byte reads need an existing row, while metadata reads can return undefined.
  if (!current) {
    throw new OfficeError('not-found', `Office record "${ref}" was not found.`);
  }
  return current;
}

export function matchRevision(ref: string, expected: number | null, actual: number | null): void {
  // Null represents absence, so create-only writes and updates race on the same check.
  if (expected !== actual) {
    throw new OfficeError(
      'stale-revision',
      `Office record "${ref}" expected revision ${expected ?? '(absent)'}, found ${actual ?? '(absent)'}.`,
    );
  }
}

export function validatePageLimit(limit: number): void {
  // A zero or fractional limit cannot advance a cursor reliably.
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new OfficeError('invalid-page', `Office page limit must be a positive integer, received ${limit}.`);
  }
}

export function pageWithRefs<Item, Ref extends string>(
  items: Item[], refOf: (item: Item) => Ref, query: PageQuery<Ref>,
): Page<Item, Ref> {
  const { after, limit = items.length + 1 } = query;
  validatePageLimit(limit);  const ordered = items.filter(item => after === undefined || refOf(item) > after)
    .sort((left, right) => {
      const a = refOf(left);
      const b = refOf(right);
      // Match the cursor's string ordering independently of the host locale.
      return a < b ? -1 : Number(a > b);
    });
  const last = ordered[limit - 1];
  // A cursor is useful only when another page exists.
  if (last !== undefined && ordered.length > limit) {
    return { items: ordered.slice(0, limit), next: refOf(last) };
  }
  return { items: ordered };
}

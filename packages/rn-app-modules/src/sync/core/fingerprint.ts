/**
 * @file Canonical payload fingerprinting and record snapshots.
 *
 * The fingerprint is the mutation's idempotency identity: an exact replay must produce the same
 * fingerprint, and a different payload must not. It is a canonical JSON encoding with sorted
 * object keys, not a hash, so the fixture can compare payloads byte for byte without a crypto
 * dependency. A host may swap in an irreversible digest on the server, but the comparison rule
 * is the same: equal fingerprint means replay, different fingerprint means conflict.
 */
import type { SyncRecord } from './contracts.js';
import { SyncInputError } from './errors.js';

/**
 * Canonical JSON: object keys sorted, arrays preserved, every JSON value encoded.
 *
 * @throws {SyncInputError} when the value is not JSON-encodable (function, symbol, bigint,
 *   undefined, non-finite number or a cycle).
 * @complexity O(size of the value).
 */
export function canonicalJson({ value }: { value: unknown }): string {
  const seen = new Set<object>();
  function encode(input: unknown): string {
    if (input === null) return 'null';
    switch (typeof input) {
      case 'string': return JSON.stringify(input);
      case 'boolean': return input ? 'true' : 'false';
      case 'number':
        if (!Number.isFinite(input)) throw new SyncInputError({ message: 'value must not contain a non-finite number' });
        return JSON.stringify(input);
      case 'object': {
        if (seen.has(input)) throw new SyncInputError({ message: 'value must not contain a cycle' });
        seen.add(input);
        const encoded = Array.isArray(input)
          ? `[${input.map(item => encode(item)).join(',')}]`
          : `{${Object.keys(input as Record<string, unknown>).sort()
            .map(key => `${JSON.stringify(key)}:${encode((input as Record<string, unknown>)[key])}`).join(',')}}`;
        seen.delete(input);
        return encoded;
      }
      default:
        throw new SyncInputError({ message: `value must be JSON-encodable, not ${typeof input}` });
    }
  }
  return encode(value);
}

/**
 * The canonical fingerprint of a mutation payload.
 *
 * @complexity O(size of the value).
 */
export function syncMutationFingerprint({ value }: { value: unknown }): string {
  return canonicalJson({ value });
}

/**
 * A frozen deep snapshot of a caller's payload. The caller's object is left untouched: plain
 * objects and arrays are cloned and the clone is frozen, so a later mutation of the input cannot
 * change a queued or dispatched payload whose fingerprint already describes it.
 *
 * @complexity O(size of the value).
 */
export function snapshotValue<T>({ value }: { value: T }): T {
  if (value === null || typeof value !== 'object') return value;
  return deepFreeze(deepClone(value));
}

/**
 * A frozen deep snapshot, so a caller mutating a returned record cannot corrupt stored state.
 * Plain objects and arrays are cloned; any other object is kept by reference and frozen.
 *
 * @complexity O(size of the value).
 */
export function snapshotRecord<T>({ record }: { record: SyncRecord<T> }): SyncRecord<T> {
  const value = record.value === null || typeof record.value !== 'object'
    ? record.value
    : deepFreeze(deepClone(record.value));
  return Object.freeze({ id: record.id, value, revision: record.revision, deleted: record.deleted });
}

function deepClone<T>(value: T): T {
  if (Array.isArray(value)) return value.map(item => deepClone(item)) as unknown as T;
  if (value !== null && typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return value;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = deepClone(item);
    return out as T;
  }
  return value;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value as Record<string, unknown>)) deepFreeze((value as Record<string, unknown>)[key]);
    Object.freeze(value);
  }
  return value;
}

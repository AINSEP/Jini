import { describe, expect, it } from 'vitest';
import { errorCodeOf, StorageFullError } from '../errors.js';

describe('errorCodeOf', () => {
  it('returns string codes and stringifies numeric codes', () => {
    expect(errorCodeOf({ error: { code: 'ENOENT' } })).toBe('ENOENT');
    expect(errorCodeOf({ error: { code: 42 } })).toBe('42');
  });

  it('returns null for missing or nullish codes and non-objects', () => {
    expect(errorCodeOf({ error: {} })).toBeNull();
    expect(errorCodeOf({ error: { code: null } })).toBeNull();
    expect(errorCodeOf({ error: { code: undefined } })).toBeNull();
    expect(errorCodeOf({ error: null })).toBeNull();
    expect(errorCodeOf({ error: 'ENOENT' })).toBeNull();
  });
});

it('leaves free space out of the disk message when unknown, and keeps the cause', () => {
  const cause = new Error('ENOSPC');
  const error = new StorageFullError({ requiredBytes: 2 * 1024 * 1024 }, { cause });
  expect(error.message).toBe('The disk is almost full (needs 2 MB). Free space or grow the disk.');
  expect(error.freeMb).toBeUndefined();
  expect(error.cause).toBe(cause);
});

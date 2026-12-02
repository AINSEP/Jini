import { errorMessageOf } from '@jini-ai/core/primitives';
import { describe, expect, it } from 'vitest';
import { isRecord } from '@jini-ai/core/records';
import { errorCode, getRecord } from '../internal.js';

describe('isRecord', () => {
  it('returns true for plain objects and arrays', () => {
    expect(isRecord({ value: {} })).toBe(true);
    expect(isRecord({ value: [] })).toBe(true);
  });
  it('returns false for null and primitives', () => {
    expect(isRecord({ value: null })).toBe(false);
    expect(isRecord({ value: 'x' })).toBe(false);
    expect(isRecord({ value: 42 })).toBe(false);
    expect(isRecord({ value: undefined })).toBe(false);
  });
});

describe('errorMessage', () => {
  it('returns the message of an Error instance', () => {
    expect(errorMessageOf({ error: new Error('boom') })).toBe('boom');
  });
  it('stringifies non-Error values', () => {
    expect(errorMessageOf({ error: 'plain' })).toBe('plain');
    expect(errorMessageOf({ error: 7 })).toBe('7');
  });
});

describe('errorCode', () => {
  it('extracts a string code field', () => {
    expect(errorCode({ err: { code: 'EPIPE' } })).toBe('EPIPE');
  });
  it('returns undefined when code is missing, not a string, or value is not a record', () => {
    expect(errorCode({ err: {} })).toBeUndefined();
    expect(errorCode({ err: { code: 42 } })).toBeUndefined();
    expect(errorCode({ err: 'not a record' })).toBeUndefined();
    expect(errorCode({ err: null })).toBeUndefined();
  });
});

describe('getRecord', () => {
  it('returns the value when it is a record', () => {
    const v = { a: 1 };
    expect(getRecord({ value: v })).toBe(v);
  });
  it('returns undefined otherwise', () => {
    expect(getRecord({ value: null })).toBeUndefined();
    expect(getRecord({ value: 'x' })).toBeUndefined();
  });
});

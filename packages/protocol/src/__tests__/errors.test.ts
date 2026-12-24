import { describe, expect, it } from 'vitest';
import { decodeApiError, GENERIC_ERROR_CODES } from '../errors.js';

describe('compatible API error decoding', () => {
  it('explains how to check an unexplained server response before retrying', () => {
    expect(decodeApiError({ body: {} }).message, 'Missing server words use the check-before-retry fallback').toBe('The server did not give a reason for this response. Check whether the change was saved before trying again.');
  });
  it('preserves a canonical message, code and metadata over conflicting legacy fields', () => {
    expect(decodeApiError({ body: { code: 'OLD', error: { code: 'FORBIDDEN', message: 'permission required', details: { permission: 'read' }, retryable: false, requestId: 'req-1' } } })).toEqual({
      code: 'FORBIDDEN', message: 'permission required', details: { permission: 'read' }, retryable: false, requestId: 'req-1',
    });
  });
  it('preserves flat code/message refusals without coercing malformed messages', () => {
    expect(decodeApiError({ body: { code: 'SECRET_IN_CONTENT', message: "Share refused: 'targets/cloudflare-pages.mjs' contains credential-shaped content." } })).toEqual({
      code: 'SECRET_IN_CONTENT', message: "Share refused: 'targets/cloudflare-pages.mjs' contains credential-shaped content.",
    });
    expect(decodeApiError({ body: { message: { text: 'unsafe' } } }, { fallbackMessage: 'fallback' })).toEqual({ message: 'fallback' });
    expect(decodeApiError({ body: { error: 'legacy wins', message: 'flat' } }).message).toBe('legacy wins');
  });
  it('preserves legacy session-invalidity codes and domain metadata', () => {
    expect(decodeApiError({ body: { error: 'sign in', code: 'UNAUTHENTICATED', details: { reason: 'expired' } } })).toEqual({ message: 'sign in', code: 'UNAUTHENTICATED', details: { reason: 'expired' } });
  });
  it.each([null, [], 42, 'bad', {}, { error: {} }, { error: ['bad'] }, { error: { message: 42 } }])('uses caller fallback for malformed messages: %j', body => {
    expect(decodeApiError({ body }, { fallbackMessage: 'request failed (500)' }).message).toBe('request failed (500)');
  });
});

describe('generic error codes', () => {
  it('names a tool that does not exist apart from a run that does not exist', () => {
    expect(GENERIC_ERROR_CODES).toContain('UNKNOWN_TOOL');
    expect(GENERIC_ERROR_CODES).toContain('NOT_FOUND');
  });
});

it.each([
  { error: 'Unavailable', errorId: 'incident' },
  { error: { message: 'Unavailable', errorId: 'incident' } },
  { error: { message: 'Unavailable', details: { errorId: 'incident' } } },
])('preserves the incident reference in %j', body => {
  expect(decodeApiError({ body })).toMatchObject({ message: 'Unavailable', errorId: 'incident' });
});

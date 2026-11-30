import { expect, it } from 'vitest';
import { createApiError, createApiErrorResponse, decodeApiError } from '../api-errors.js';
import { RUN_PROTOCOL_VERSION, type RunProtocolEvent } from '../run-events.js';
import { isTerminalRunState, RUN_STATES, TERMINAL_RUN_STATES } from '../run.js';

it('classifies the complete run vocabulary while retaining the wire cancellation spelling', () => {
  expect(RUN_STATES).toEqual(['queued', 'starting', 'running', 'succeeded', 'failed', 'cancelled']);
  expect(TERMINAL_RUN_STATES).toEqual(['succeeded', 'failed', 'cancelled']);
  expect(RUN_STATES.map(state => isTerminalRunState({ state }))).toEqual([false, false, false, true, true, true]);
  const event: RunProtocolEvent = {
    runId: 'run-1', eventId: 'run-1:2', opaqueCursor: '2', protocolVersion: RUN_PROTOCOL_VERSION,
    ts: 100, kind: 'end', payload: { code: null, status: 'canceled' }, durability: 'durable',
  };
  expect(event).toEqual({
    runId: 'run-1', eventId: 'run-1:2', opaqueCursor: '2', protocolVersion: 1,
    ts: 100, kind: 'end', payload: { code: null, status: 'canceled' }, durability: 'durable',
  });
});

it('round trips pack-owned API codes and metadata without copying details', () => {
  const details = { attempt: 2, reasons: ['lease expired'] };
  const error = createApiError({ code: 'LEASE_EXPIRED', message: 'The lease expired. Retry the request.' }, {
    details, retryable: true, requestId: 'request-1',
  });
  const body = createApiErrorResponse({ error });
  expect(body).toEqual({ error: { code: 'LEASE_EXPIRED', message: 'The lease expired. Retry the request.',
    details, retryable: true, requestId: 'request-1' } });
  expect(body.error).toBe(error);
  expect(decodeApiError({ body })).toEqual(error);
  expect(decodeApiError({ body }).details).toBe(details);
  expect(createApiError({ code: 'NOT_FOUND', message: 'Run not found.' })).toEqual({ code: 'NOT_FOUND', message: 'Run not found.' });
});

it.each([null, undefined, [], false, 42, 'failure'])(
  'uses the caller fallback for a non-record response: %j', body => {
    expect(decodeApiError({ body }, { fallbackMessage: 'The request failed. Retry it.' }))
      .toEqual({ message: 'The request failed. Retry it.' });
    expect(decodeApiError({ body })).toEqual({ message: 'The server did not give a reason for this response. Check whether the change was saved before trying again.' });
  },
);

it.each([
  { body: { error: 'legacy', message: 'flat', code: 'LEGACY' }, expected: { message: 'legacy', code: 'LEGACY' } },
  { body: { error: [], message: '', retryable: false, requestId: '' }, expected: { message: '', retryable: false, requestId: '' } },
  { body: { error: null, message: 'flat', details: null }, expected: { message: 'flat', details: null } },
  { body: { error: { message: 42, code: 3, retryable: 'yes', requestId: null }, message: 'ignored' }, expected: { message: 'fallback' } },
  { body: { error: { message: 'nested', details: [] }, details: 'ignored' }, expected: { message: 'nested', details: [] } },
])('decodes legacy and canonical envelopes without coercion: $body', ({ body, expected }) => {
  expect(decodeApiError({ body }, { fallbackMessage: 'fallback' })).toEqual(expected);
});

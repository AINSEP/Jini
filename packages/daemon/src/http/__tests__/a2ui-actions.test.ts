import assert from 'node:assert/strict';
import { expect, test } from 'vitest';
import { parseRendererToAgentMessage } from '@jini-ai/protocol/a2ui';

import { a2uiNotPendingBody, answerA2uiAction, deliverA2uiAction, readA2uiAction } from '../a2ui-actions.js';
import { createSurfaceExchangeStore } from '../../surface-exchanges.js';
import { createTimeoutScheduler } from '../../scheduler.js';

const ACTION = { version: 'v1.0', action: { name: 'submit', surfaceId: 'ex-1', sourceComponentId: 'btn', timestamp: '2026-01-01T00:00:00Z', context: {} } };

test('rejects an invalid exchangeId even when a valid functionResponse has no surfaceId', () => {
  // A surface-scoped action would let the later surfaceId cross-check mask a missing ID guard.
  const message = { version: 'v1.0', functionResponse: { functionCallId: 'call-1', call: 'greetUser', value: 'hi' } };
  for (const exchangeId of [undefined, null, '', 42]) {
    assert.deepEqual(readA2uiAction({ parseRendererMessage: parseRendererToAgentMessage, rawBody: { exchangeId, message } }), {
      ok: false,
      error: { error: "'exchangeId' must be a non-empty string", code: 'VALIDATION_ERROR' },
    });
  }
});

test('rejects a null or absent A2UI body with a validation error', () => {
  for (const body of [null, undefined]) {
    assert.deepEqual(readA2uiAction({ parseRendererMessage: parseRendererToAgentMessage, rawBody: body }), {
      ok: false,
      error: { error: "'exchangeId' must be a non-empty string", code: 'VALIDATION_ERROR' },
    });
  }
});

test('refuses a schema-invalid message with the schema reason, and a mismatched declared surfaceId', () => {
  const invalid = readA2uiAction({ parseRendererMessage: parseRendererToAgentMessage, rawBody: { exchangeId: 'ex-1', message: { version: 'v1.0', action: { name: 'x' } } } });
  assert.equal(invalid.ok, false);
  assert.equal(!invalid.ok && invalid.error.code, 'VALIDATION_ERROR');
  assert.deepEqual(readA2uiAction({ parseRendererMessage: parseRendererToAgentMessage, rawBody: { exchangeId: 'ex-2', message: ACTION } }), {
    ok: false,
    error: { error: 'message declares surfaceId "ex-1", which does not match exchangeId "ex-2"', code: 'VALIDATION_ERROR' },
  });
});

test('accepts a matching action and delivers it on the a2ui channel with no toolId', () => {
  const read = readA2uiAction({ parseRendererMessage: parseRendererToAgentMessage, rawBody: { exchangeId: 'ex-1', message: ACTION } });
  assert.equal(read.ok, true);
  const calls: unknown[] = [];
  const store = { deliver: (...args: unknown[]) => { calls.push(args); return { ok: true } as const; } };
  const result = deliverA2uiAction({ store: store as never, exchangeId: 'ex-1', principalId: 'p', message: read.ok ? read.message : ACTION as never });
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(calls, [[{ exchangeId: 'ex-1', principalId: 'p', params: { message: read.ok ? read.message : null } }, { channel: 'a2ui' }]]);
  assert.deepEqual(a2uiNotPendingBody({ reason: 'unknown-or-closed' }),
    { error: 'that surface is no longer waiting for an answer', code: 'SURFACE_NOT_PENDING', reason: 'unknown-or-closed' });
});

test('checks a renderer error’s declared surface but accepts errors correlated solely by function call', () => {
  const read = (message: unknown) => readA2uiAction({ parseRendererMessage: parseRendererToAgentMessage, rawBody: { exchangeId: 'ex-2', message } });
  const wrong = { version: 'v1.0', error: { code: 'VALIDATION_FAILED', surfaceId: 'ex-1', path: '/components/0', message: 'Missing label' } };
  assert.deepEqual(read(wrong), { ok: false, error: {
    error: 'message declares surfaceId "ex-1", which does not match exchangeId "ex-2"', code: 'VALIDATION_ERROR',
  } });
  const functionError = { version: 'v1.0', error: { code: 'CALL_FAILED', functionCallId: 'call-1', message: 'No result' } };
  assert.deepEqual(read(functionError), { ok: true, exchangeId: 'ex-2', message: functionError });
});

test('drops a late render receipt quietly, while a late click is still refused', async () => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: { nowMs: () => Date.now() },
    idGenerator: { newId: () => globalThis.crypto.randomUUID() }, defaultChannel: 'a2ui' });
  const deps = { surfaceExchanges, principalHeader: 'x-principal', parseRendererMessage: parseRendererToAgentMessage };
  const post = (name: string) => answerA2uiAction({ deps, request: { headers: new Headers({ 'x-principal': 'p' }),
    body: { exchangeId: 'ex-1', message: { ...ACTION, action: { ...ACTION.action, name } } } } as never });
  expect(post('jini.surfaceMounted').status).toBe(202);
  expect(post('submit').status).toBe(409);
});

test('routes render receipts and user answers to distinct exchanges', async () => {
  const surfaceExchanges = createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}),
    clock: { nowMs: () => Date.now() }, idGenerator: { newId: () => globalThis.crypto.randomUUID() }, defaultChannel: 'a2ui' });
  const deps = { surfaceExchanges, principalHeader: 'x-principal', parseRendererMessage: parseRendererToAgentMessage };
  const open = (channel: string) => surfaceExchanges.open({ binding: { channel, toolId: 't', principalId: 'p' }, emit: async () => {} });
  const interactive = open('a2ui');
  const render = open('jini.surfaceMounted');
  const post = (exchangeId: string, name: string) => answerA2uiAction({ deps, request: {
    headers: new Headers({ 'x-principal': 'p' }),
    body: { exchangeId, message: { ...ACTION, action: { ...ACTION.action, name, surfaceId: exchangeId } } },
  } });
  try {
    await expect(post(interactive.id, 'jini.surfaceMounted').json()).resolves.toEqual({ delivered: false });
    expect(post(render.id, 'submit').status).toBe(409);
    expect(post(interactive.id, 'submit').status).toBe(202);
    expect(post(render.id, 'jini.surfaceMounted').status).toBe(202);
    await expect(render.receive({})).resolves.toMatchObject({ params: { message: { action: { name: 'jini.surfaceMounted' } } } });
    const error = { code: 'VALIDATION_FAILED', surfaceId: render.id, path: '/components/0', message: 'Missing label' };
    const refusal = answerA2uiAction({ deps, request: { headers: new Headers({ 'x-principal': 'p' }),
      body: { exchangeId: render.id, message: { version: 'v1.0', error } } } });
    expect(refusal.status).toBe(202);
    await expect(render.receive({})).resolves.toMatchObject({ params: { message: { error } } });
    await expect(interactive.receive({})).resolves.toMatchObject({ params: { message: { action: { name: 'submit' } } } });
  } finally {
    interactive.close({});
    render.close({});
  }
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSurfaceExchangeStore } from '../../surface-exchanges.js';
import { createTimeoutScheduler } from '../../scheduler.js';
import { deliverSurfaceCallback, InvalidSurfaceCallbackBackoffError, isSurfaceCallbackPermitted } from '../surface-callback.js';
import * as restoration from '../surface-restoration.js';
import { createManualScheduler } from './fakes/route-host.js';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

/** What the host lends a callback: a hand-driven scheduler and a signal nobody aborts. */
const hostParts = () => ({ scheduler: createManualScheduler(), signal: new AbortController().signal });

/** The answer as `{ status, body }`: JSON where the body is JSON. */
async function answered(response: Response): Promise<{ status: number; body: unknown }> {
  return { status: response.status, body: await response.json() };
}

describe('surface callback admission', () => {
  it('requires explicit typed-answer opt-in even with an exchange', () => {
    const input = { toolId: 'neutral_choice', answersAnExchange: true, admitted: true, exchangeOnly: true };
    expect(isSurfaceCallbackPermitted(input, { typedAnswer: true })).toBe(false);
    expect(isSurfaceCallbackPermitted(input, { typedAnswer: true, acceptsTypedAnswer: true })).toBe(true);
    expect(isSurfaceCallbackPermitted({ ...input, admitted: false })).toBe(false);
    expect(isSurfaceCallbackPermitted({ ...input, answersAnExchange: false })).toBe(false);
    expect(isSurfaceCallbackPermitted({ ...input, answersAnExchange: false, exchangeOnly: false })).toBe(true);
  });
});

describe('terminal surface callback delivery', () => {
  const makeStore = (newId: () => string = () => globalThis.crypto.randomUUID()) => createSurfaceExchangeStore({ scheduler: createTimeoutScheduler({}), clock: { nowMs: () => Date.now() }, idGenerator: { newId }, defaultChannel: 'mcp-ui' });
  it('delivers only to a matching principal/tool and returns the existing acknowledgment', async () => {
    const store = makeStore();
    const exchange = store.open({ binding: { toolId: 'neutral_connect', principalId: 'reader' }, emit: async () => {} });
    const params = { decision: 'skip' };
    const input = { store, exchangeId: exchange.id, principalId: 'reader', toolId: 'neutral_connect', params, admit: () => true };
    try {
      for (const binding of [{ principalId: 'other' }, { toolId: 'other' }]) {
        expect(await answered(await deliverSurfaceCallback({ ...input, ...binding, ...hostParts() }))).toEqual({ status: 409, body: { error: 'that dialog is no longer waiting for an answer', code: 'SURFACE_NOT_PENDING', reason: 'binding-mismatch' } });
      }
      const received = exchange.receive({});
      expect(await answered(await deliverSurfaceCallback({ ...input, ...hostParts() }))).toEqual({ status: 202, body: { delivered: true } });
      expect(await received).toEqual({ status: 'received', params });
    } finally { exchange.close({}); }
  });

  it('binds callbacks to MCP UI explicitly and lets the host choose the refusal status', async () => {
    const store = createSurfaceExchangeStore({
      scheduler: createTimeoutScheduler({}), clock: { nowMs: Date.now },
      idGenerator: { newId: () => globalThis.crypto.randomUUID() }, defaultChannel: 'other',
    });
    const binding = { toolId: 'neutral_connect', principalId: 'reader' };
    const unrelated = store.open({ binding, emit: async () => {} });
    const ui = store.open({ binding: { ...binding, channel: 'mcp-ui' }, emit: async () => {} });
    const input = { ...hostParts(), ...binding, store, params: { decision: 'skip' }, admit: () => true };
    const options = { channel: 'mcp-ui', undeliveredStatus: 403 } as const;
    try {
      expect(await answered(await deliverSurfaceCallback({ ...input, exchangeId: unrelated.id }, options)))
        .toEqual({ status: 403, body: { error: 'that dialog is no longer waiting for an answer', code: 'SURFACE_NOT_PENDING', reason: 'binding-mismatch' } });
      const receiving = ui.receive({});
      expect(await answered(await deliverSurfaceCallback({ ...input, exchangeId: ui.id }, options)))
        .toEqual({ status: 202, body: { delivered: true } });
      expect(await receiving).toEqual({ status: 'received', params: input.params });
    } finally {
      unrelated.close({});
      ui.close({});
    }
  });

  it.each([undefined, 'host-channel'])('delivers on the configured channel (%s)', async channel => {
    const store = makeStore();
    const binding = { toolId: 'neutral_connect', principalId: 'reader', ...(channel === undefined ? {} : { channel }) };
    const exchange = store.open({ binding, emit: async () => {} });
    const params = { decision: 'confirm' };
    const input = { ...hostParts(), store, exchangeId: exchange.id, principalId: binding.principalId, toolId: binding.toolId, params, admit: () => true };
    const received = exchange.receive({});
    try {
      const wrongChannel = channel === undefined ? 'host-channel' : 'mcp-ui';
      expect(await answered(await deliverSurfaceCallback(input, { channel: wrongChannel }))).toEqual({
        status: 409, body: { error: 'that dialog is no longer waiting for an answer', code: 'SURFACE_NOT_PENDING', reason: 'binding-mismatch' },
      });
      const options = channel === undefined ? {} : { channel };
      expect(await answered(await deliverSurfaceCallback(input, options))).toEqual({ status: 202, body: { delivered: true } });
      expect(await received).toEqual({ status: 'received', params });
    } finally { exchange.close({}); }
  });

  it.each(['fixed', 'computed'])('retries a miss once after the %s backoff', async policy => {
    vi.useFakeTimers();
    const store = makeStore(() => 'late-exchange');
    const deliver = vi.spyOn(store, 'deliver');
    const backoff = vi.fn((attempt: number) => attempt * 240);
    const binding = { toolId: 'neutral_connect', principalId: 'reader', channel: 'host-channel' };
    const params = { decision: 'confirm' };
    const pending = deliverSurfaceCallback({ ...hostParts(), store, exchangeId: 'late-exchange', toolId: binding.toolId,
      principalId: binding.principalId, params, admit: () => true }, { channel: binding.channel, backoffMs: policy === 'fixed' ? 240 : backoff });
    const exchange = store.open({ binding, emit: async () => {} });
    const received = exchange.receive({});
    try {
      await vi.advanceTimersByTimeAsync(239);
      expect(deliver).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await answered(await pending)).toEqual({ status: 202, body: { delivered: true } });
      expect(await received).toEqual({ status: 'received', params });
      expect(deliver).toHaveBeenCalledTimes(2);
      expect(backoff.mock.calls).toEqual(policy === 'fixed' ? [] : [[1]]);
    } finally { exchange.close({}); }
  });

  it.each([-1, Number.NaN, Infinity, () => -1, () => Infinity])('rejects invalid backoff %s with a typed error', async backoffMs => {
    const pending = deliverSurfaceCallback({ ...hostParts(), store: makeStore(), exchangeId: 'unknown', principalId: 'reader',
      toolId: 'neutral_connect', params: {}, admit: () => true }, { backoffMs });
    await expect(pending).rejects.toThrow(InvalidSurfaceCallbackBackoffError);
    await expect(pending).rejects.toMatchObject({ code: 'INVALID_SURFACE_CALLBACK_BACKOFF' });
  });

  it('cancels the delayed retry when the caller aborts', async () => {
    vi.useFakeTimers();
    const store = makeStore();
    const deliver = vi.spyOn(store, 'deliver');
    const controller = new AbortController();
    const pending = deliverSurfaceCallback({ ...hostParts(), store, exchangeId: 'unknown', principalId: 'reader',
      toolId: 'neutral_connect', params: {}, admit: () => true, signal: controller.signal }, { backoffMs: 240 });
    controller.abort();
    const answer = await answered(await pending);
    expect(answer).toEqual({ status: 409, body: { error: 'that dialog is no longer waiting for an answer', code: 'SURFACE_NOT_PENDING', reason: 'unknown-or-closed' } });
    expect(vi.getTimerCount()).toBe(0);
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it('refuses typed secrets and unadmitted tools before store access', async () => {
    const store = makeStore();
    const deliver = vi.spyOn(store, 'deliver');
    const refused = await deliverSurfaceCallback({ ...hostParts(), store, exchangeId: 'unknown', principalId: 'reader', toolId: 'neutral_secret', params: { __typedAnswer: 'fixture' }, admit: () => false });
    expect(refused.status).toBe(403);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('returns the unchanged closed/unknown response without executing anything', async () => {
    const answer = await deliverSurfaceCallback({ ...hostParts(), store: makeStore(), exchangeId: 'unknown', principalId: 'reader', toolId: 'neutral_connect', params: {}, admit: () => true });
    expect(await answered(answer)).toEqual({ status: 409, body: { error: 'that dialog is no longer waiting for an answer', code: 'SURFACE_NOT_PENDING', reason: 'unknown-or-closed' } });
  });

  it('restores an explicit request without delivering its parameters', async () => {
    const handled = new Response('restored');
    const restore = vi.spyOn(restoration, 'restoreSurface').mockResolvedValue({ handled: true, response: handled });
    const store = makeStore(); const deliver = vi.spyOn(store, 'deliver');
    const answer = await deliverSurfaceCallback({ ...hostParts(), store, exchangeId: 'old', principalId: 'reader', toolId: 'neutral_connect', params: { value: 'human-only' }, admit: () => true }, { restoreOnly: true });
    expect(answer).toBe(handled);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(restore.mock.calls[0]).toHaveLength(1);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('keeps the explicit restore miss response unchanged', async () => {
    vi.spyOn(restoration, 'restoreSurface').mockResolvedValue({ handled: false });
    const answer = await deliverSurfaceCallback({ ...hostParts(), store: makeStore(), exchangeId: 'old', principalId: 'reader', toolId: 'neutral_connect', params: {}, admit: () => true }, { restoreOnly: true });
    expect(await answered(answer)).toEqual({ status: 409, body: { code: 'SURFACE_NOT_PENDING' } });
  });

  it.each([true, false])('passes a late answer only through restoration (restored=%s)', async restored => {
    const handled = new Response('restored');
    const restore = vi.spyOn(restoration, 'restoreSurface').mockResolvedValue(restored ? { handled: true, response: handled } : { handled: false });
    const params = { value: 'human-only' };
    const answer = await deliverSurfaceCallback({ ...hostParts(), store: makeStore(), exchangeId: 'old', principalId: 'reader', toolId: 'neutral_connect', params, admit: () => true }, { restoreOnMiss: true });
    expect(restore.mock.calls[0]?.[1]).toEqual({ params });
    if (restored) expect(answer).toBe(handled);
    else expect(answer.status).toBe(409);
  });
});

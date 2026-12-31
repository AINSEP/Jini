import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSqliteDetachedSurfaceExchangeStore, type DetachedSurfaceExchangeStore } from '../sqlite.js';

let dir: string;
let now: number;
let nextId: number;
let opened: Set<DetachedSurfaceExchangeStore>;
const binding = { principalId: 'person', toolId: 'tool', channel: 'form' };
const input = { binding, expiresAtMs: 200, emission: { channel: 'question', payload: { prompt: 'Proceed?' } } };

function open() {
  const store = createSqliteDetachedSurfaceExchangeStore({
    path: join(dir, 'surfaces.sqlite'),
    clock: { nowMs: () => now },
    idGenerator: { newId: () => String(++nextId) },
  });
  opened.add(store);
  return store;
}

function close(store: DetachedSurfaceExchangeStore) {
  store.close({});
  opened.delete(store);
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'jini-detached-surfaces-'));
  opened = new Set();
  now = 100;
  nextId = 0;
});

afterEach(() => {
  for (const store of opened) close(store);
  rmSync(dir, { recursive: true, force: true });
});

describe('detached SQLite surface exchanges', () => {
  it('restores after reopening and accepts just one answer across connections', () => {
    const first = open();
    const card = first.present(input);
    expect(card).toEqual({ ...input, exchangeId: '1' });
    close(first);
    const second = open();
    const other = open();
    const key = { exchangeId: card.exchangeId, binding };
    expect(second.listPending({ binding })).toEqual([card]);
    expect(second.restore(key)).toEqual({ ...card, status: 'pending' });
    expect(second.answer({ ...key, params: { allow: true } })).toBe(true);
    expect(other.answer({ ...key, params: { allow: false } })).toBe(false);
    expect(other.revoke(key)).toBe(false);
    expect(other.listPending({ binding })).toEqual([]);
    close(second);
    close(other);
    now = 300;
    expect(open().restore(key)).toEqual({ ...card, status: 'answered', params: { allow: true } });
  });

  it.each(['principalId', 'toolId', 'channel'] as const)('requires the exact %s on every access', field => {
    const store = open();
    const { exchangeId } = store.present(input);
    const mismatched = { ...binding, [field]: 'other' };
    const key = { exchangeId, binding: mismatched };
    expect(store.listPending({ binding: mismatched })).toEqual([]);
    expect(store.restore(key)).toBeUndefined();
    expect(store.revoke(key)).toBe(false);
    expect(store.answer({ ...key, params: {} })).toBe(false);
    expect(store.answer({ exchangeId, binding, params: {} })).toBe(true);
  });

  it('refuses at the absolute expiry boundary', () => {
    const store = open();
    const { exchangeId } = store.present(input);
    now = input.expiresAtMs;
    expect(store.present.bind(store, input)).toThrow('future finite deadline');
    expect(store.listPending({ binding })).toEqual([]);
    expect(store.restore({ exchangeId, binding })).toBeUndefined();
    expect(store.revoke({ exchangeId, binding })).toBe(false);
    expect(store.answer({ exchangeId, binding, params: {} })).toBe(false);
  });

  it('persists revocation and keeps identifiers single-use', () => {
    const store = open();
    const { exchangeId } = store.present(input);
    expect(store.revoke({ exchangeId, binding })).toBe(true);
    close(store);
    const reopened = open();
    expect(reopened.revoke({ exchangeId, binding })).toBe(false);
    expect(reopened.restore({ exchangeId, binding })).toBeUndefined();
    expect(reopened.listPending({ binding })).toEqual([]);
    expect(reopened.answer({ exchangeId, binding, params: {} })).toBe(false);
    nextId = 0;
    expect(() => reopened.present(input)).toThrow(/UNIQUE/i);
    const next = open().present(input);
    expect(next.exchangeId).toBe('2');
    expect(reopened.restore({ exchangeId: next.exchangeId, binding })).toEqual({ ...next, status: 'pending' });
  });
});

it('resumes the saved operation only once after a bound confirmation across restarts', async () => {
  const first = open();
  const operation = { runId: 'run', executionId: 'call', input: { ref: 'document' } };
  const card = first.present({ ...input, operation });
  expect(card).not.toHaveProperty('operation');
  close(first);
  const calls: unknown[] = [];
  const key = { exchangeId: card.exchangeId, binding };
  const resume = async (saved: unknown) => { calls.push(saved); };
  const second = open();
  expect(await second.resumeApproved({ ...key, resume })).toBe(false);
  expect(second.answer({ ...key, params: { decision: 'confirm' } })).toBe(true);
  close(second);
  const third = open();
  expect(third.listApproved({ binding })).toEqual([card.exchangeId]);
  expect(await third.resumeApproved({ ...key, binding: { ...binding, principalId: 'other' }, resume })).toBe(false);
  const results = await Promise.all([third, open()].map(store => store.resumeApproved({ ...key, resume })));
  expect(results.sort()).toEqual([false, true]);
  expect(calls).toEqual([operation]);
});

it('never resumes declined or expired operations, or retries a failed callback', async () => {
  const store = open();
  const operation = { runId: 'run', executionId: 'call', input: {} };
  const resume = async () => { throw new Error('effect failed'); };
  for (const decision of ['decline', 'confirm', 'confirm']) {
    const { exchangeId } = store.present({ ...input, operation: { ...operation, executionId: String(nextId) } });
    const key = { exchangeId, binding };
    store.answer({ ...key, params: { decision } });
    if (nextId === 2) await expect(store.resumeApproved({ ...key, resume })).rejects.toThrow('effect failed');
    if (nextId === 3) now = input.expiresAtMs;
    expect(await open().resumeApproved({ ...key, resume })).toBe(false);
  }
});

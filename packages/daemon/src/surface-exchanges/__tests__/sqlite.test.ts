import { DatabaseSync } from 'node:sqlite';
import { createSqliteConfirmationStore } from '../sqlite.js';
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

it('retires only the restarting owner and retries a lost close notification without replaying the action', () => {
  const path = join(dir, 'cards.sqlite');
  const card = { executionId: 'one', runId: 'run', toolId: 'save', principalId: 'person' };
  const first = new DatabaseSync(path);
  try {
    for (const owner of ['a', 'b']) createSqliteConfirmationStore({ db: first, owner, closeCard() {} }).save(card);
  } finally { first.close(); }
  const db = new DatabaseSync(path);
  try {
    const reason = 'The service restarted.';
    const interrupted = createSqliteConfirmationStore({ db, owner: 'a', closeCard() { throw new Error('offline'); } });
    expect(() => interrupted.closePending({ reason })).toThrow('offline');
    expect(interrupted.take(card)).toBe(false);
    const closed: unknown[] = [];
    const restored = createSqliteConfirmationStore({ db, owner: 'a', closeCard: value => { closed.push(value); } });
    restored.closePending({ reason });
    restored.closePending({ reason });
    expect(closed).toEqual([{ ...card, reason }]);
    const other = createSqliteConfirmationStore({ db, owner: 'b', closeCard() {} });
    expect(other.take(card)).toBe(true);
    expect(other.take(card)).toBe(false);
  } finally { db.close(); }
});

describe('restoring a waiting tool', () => {
  const operation = { runId: 'run', input: { title: 'draft', page: 3 } };

  it('needs the original input and a human answer, and claims once across connections', async () => {
    const first = open();
    const { exchangeId } = first.present({ ...input, operation });
    close(first);
    const second = open();
    const other = open();
    const key = { exchangeId, binding };
    const calls: unknown[] = [];
    const execute = async (args: unknown) => { calls.push(args); return 'done'; };
    const request = { ...key, ...operation, execute };
    expect(await second.resumeOperation(request)).toBeUndefined();
    expect(second.answer({ ...key, params: { decision: 'confirm' } })).toBe(true);
    expect(await other.resumeOperation({ ...request, input: { ...operation.input, page: 4 } })).toBeUndefined();
    expect(await other.resumeOperation({ ...request, runId: 'other' })).toBeUndefined();
    expect(await other.resumeOperation({ ...request, binding: { ...binding, principalId: 'other' } })).toBeUndefined();
    expect(calls).toEqual([]);
    const reordered = { ...request, input: { page: 3, title: 'draft' } };
    expect(await Promise.all([other.resumeOperation(reordered), second.resumeOperation(request)])).toEqual(['done', undefined]);
    expect(calls).toEqual([{ ...key, ...operation }]);
    expect(await open().resumeOperation(request)).toBeUndefined();
  });

  it.each(['cancel', 'unexpected'])('never dispatches a %s reply', async decision => {
    const store = open();
    const { exchangeId } = store.present({ ...input, operation });
    const key = { exchangeId, binding };
    store.answer({ ...key, params: { decision } });
    expect(await open().resumeOperation({ ...key, ...operation, execute: async () => 'ran' })).toBeUndefined();
  });

  it('keeps the claim when execution fails after a possible write', async () => {
    const store = open();
    const { exchangeId } = store.present({ ...input, operation });
    const key = { exchangeId, binding };
    store.answer({ ...key, params: { decision: 'confirm' } });
    const execute = async () => { throw new Error('interrupted'); };
    await expect(store.resumeOperation({ ...key, ...operation, execute })).rejects.toThrow('interrupted');
    expect(await open().resumeOperation({ ...key, ...operation, execute })).toBeUndefined();
  });
});

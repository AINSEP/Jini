import { expect, test, vi } from 'vitest';
import { captureTurnSnapshot, receiptFromSnapshots, undoTurnChangeReceipt, type TurnSnapshot } from '../index.js';

const bytes = (text: string) => new TextEncoder().encode(text);
function source(...entries: [string, string, number][]) {
  return {
    maxTreeBytes: 6, maxFiles: 3,
    async *list() { for (const [id, , maxBytes] of entries) yield { id, maxBytes }; },
    read: vi.fn(async ({ id }: { id: string }) => bytes(entries.find(([key]) => key === id)![1])),
  };
}
const complete = (...entries: [string, string][]): TurnSnapshot => ({ complete: true, files: new Map(entries) });

test('charges actual UTF-8 bytes, keeps BOM and empty files under opaque IDs', async () => {
  const input = source(['__proto__', '\uFEFF', 4], ['a/b', '雪', 5], ['empty', '', 1]);
  expect(await captureTurnSnapshot(input)).toEqual(complete(['__proto__', '\uFEFF'], ['a/b', '雪'], ['empty', '']));
  expect(input.read.mock.calls).toEqual([[{ id: '__proto__', maxBytes: 4 }], [{ id: 'a/b', maxBytes: 3 }], [{ id: 'empty', maxBytes: 0 }]]);
});

test('stops at first excess or invalid entry and drops partial results', async () => {
  const input = source(['a', '1234', 4], ['b', '雪', 3], ['c', '', 1]);
  expect(await captureTurnSnapshot(input)).toEqual({ complete: false, reason: 'limit' });
  expect(input.read).toHaveBeenCalledTimes(2);
  input.read.mockClear();
  expect(await captureTurnSnapshot({ ...input, maxFiles: 1 })).toEqual({ complete: false, reason: 'limit' });
  expect(input.read).toHaveBeenCalledTimes(1);
  const duplicate = source(['a', '', 0], ['a', '', 1]);
  expect(await captureTurnSnapshot(duplicate)).toEqual({ complete: false, reason: 'invalid' });
  expect(duplicate.read).toHaveBeenCalledTimes(1);
});

test('rejects invalid budgets and IDs before reading', async () => {
  const invalid = { complete: false, reason: 'invalid' };
  const input = source(['a', '', 1]);
  const list = vi.fn(input.list);
  expect(await captureTurnSnapshot({ ...input, list, maxFiles: 1.5 })).toEqual(invalid);
  expect(await captureTurnSnapshot({ ...input, list, maxTreeBytes: -1 })).toEqual(invalid);
  expect(list).not.toHaveBeenCalled();
  for (const bad of [source(['', '', 1]), source(['a', '', Infinity])]) {
    expect(await captureTurnSnapshot(bad)).toEqual(invalid);
    expect(bad.read).not.toHaveBeenCalled();
  }
});

test('distinguishes invalid text, denied paths and enumeration faults', async () => {
  const input = source(['x', 'a\0', 3]);
  expect(await captureTurnSnapshot(input)).toEqual({ complete: false, reason: 'invalid' });
  input.read.mockResolvedValueOnce(Uint8Array.of(0xff));
  expect(await captureTurnSnapshot(input)).toEqual({ complete: false, reason: 'invalid' });
  input.read.mockRejectedValueOnce(new Error('path denied'));
  expect(await captureTurnSnapshot(input)).toEqual({ complete: false, reason: 'read' });
  expect(await captureTurnSnapshot({ ...input, list() { throw new Error('generation lost'); } })).toEqual({ complete: false, reason: 'read' });
});

test('aborting during enumeration or read rejects, even when a port returns normally', async () => {
  const input = source(['x', '', 1]);
  const walk = new AbortController();
  async function* list() { walk.abort(); yield { id: 'x', maxBytes: 1 }; }
  await expect(captureTurnSnapshot({ ...input, list }, { signal: walk.signal })).rejects.toMatchObject({ name: 'AbortError' });
  expect(input.read).not.toHaveBeenCalled();
  const read = new AbortController();
  input.read.mockImplementationOnce(async () => { read.abort(); return bytes(''); });
  await expect(captureTurnSnapshot(input, { signal: read.signal })).rejects.toMatchObject({ name: 'AbortError' });
  expect(input.read).toHaveBeenCalledWith({ id: 'x', maxBytes: 1, signal: read.signal });
});

test('complete evidence distinguishes creation, empty deletion, unexplained edits and reversible foreign writes', async () => {
  const receipt = receiptFromSnapshots({
    turnId: 't', before: complete(['b', ''], ['c', 'old'], ['d', 'same']), after: complete(['a', ''], ['c', 'new'], ['d', 'same']),
    attributed: [{ id: 'a', before: null, after: '' }], foreignIds: new Set(['d', 'e']),
  });
  expect(receipt.changes).toEqual([
    { id: 'a', before: null, after: '' },
    { id: 'b', before: '', after: null, unverified: true },
    { id: 'c', before: 'old', after: 'new', unverified: true },
    { id: 'd', before: 'same', after: 'same', interleaved: true },
    { id: 'e', before: null, after: null, interleaved: true },
  ]);
  const apply = vi.fn(async () => ({ conflicts: [] }));
  const read = async () => new Map(receipt.changes.map(change => [change.id, change.after]));
  expect(await undoTurnChangeReceipt({ receipt, port: { read, apply } })).toEqual({ status: 'unverified', conflicts: ['b', 'c', 'd', 'e'] });
  expect(apply).not.toHaveBeenCalled();
});

test('concurrent turns retain their own endpoints, including coalesced net-zero edits', () => {
  const snapshots = { before: complete(['a', '0']), after: complete(['a', '2']) };
  const changes = [{ id: 'a', before: '0', after: '1' }, { id: 'a', before: '1', after: '0' }];
  expect(receiptFromSnapshots({ ...snapshots, turnId: 'first', attributed: changes, foreignIds: new Set() }).changes)
    .toEqual([{ id: 'a', before: '0', after: '0', interleaved: true }]);
  const second = { id: 'a', before: '0', after: '2', unverified: true } as const;
  expect(receiptFromSnapshots({ ...snapshots, turnId: 'second', attributed: [second], foreignIds: new Set(['a']) }).changes)
    .toEqual([{ ...second, interleaved: true }]);
  expect(receiptFromSnapshots({ ...snapshots, after: snapshots.before, turnId: 'clean', attributed: changes, foreignIds: new Set() }).changes).toEqual([]);
});

test('incomplete evidence never invents deletions or permits partial undo', async () => {
  const change = { id: 'a', before: 'x', after: 'y' };
  const receipt = receiptFromSnapshots({ turnId: 't', before: complete(['other', 'keep']), after: { complete: false, reason: 'read' },
    attributed: [change], foreignIds: new Set(['other', 'a']) });
  expect(receipt).toEqual({ turnId: 't', untrackedChanges: true, changes: [{ ...change, interleaved: true }] });
  const apply = vi.fn(async () => ({ conflicts: [] }));
  expect(await undoTurnChangeReceipt({ receipt, port: { read: async () => new Map([['a', 'y']]), apply } }))
    .toEqual({ status: 'unverified', conflicts: ['a'], untrackedChanges: true });
  expect(apply).not.toHaveBeenCalled();
});

test('tracks explicitly binary UTF-8 bytes by hash, and keeps unrelated text unchanged', async () => {
  const capture = (binary: string) => captureTurnSnapshot({
    maxFiles: 2, maxTreeBytes: 6,
    async *list() {
      yield { id: 'asset', maxBytes: 3, binary: true as const };
      yield { id: 'text', maxBytes: 3 };
    },
    async read({ id }) { return bytes(id === 'asset' ? binary : 'txt'); },
  }, { includeBinary: true });

  const before = await capture('abc');
  const after = await capture('xyz');
  expect(before).toMatchObject({ complete: true, files: new Map([['text', 'txt']]) });
  const receipt = receiptFromSnapshots({ turnId: 'turn', before, after, attributed: [], foreignIds: new Set() });
  expect(receipt.changes).toEqual([expect.objectContaining({
    id: 'asset', unverified: true,
    beforeBinary: expect.objectContaining({
      sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', size: 3,
    }),
    afterBinary: expect.objectContaining({ size: 3 }),
  })]);
});

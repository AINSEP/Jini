import { expect, test, vi } from 'vitest';
import { createTurnChangeReceipt, undoTurnChangeReceipt, type TurnChangeUndoPort } from '../index.js';

function workspace(initial: [string, string][]) {
  const files = new Map(initial);
  const read: TurnChangeUndoPort['read'] = async ({ ids }) => new Map(ids.map(id => [id, files.get(id) ?? null]));
  const apply = vi.fn<TurnChangeUndoPort['apply']>(async ({ changes }) => {
    const conflicts = changes.filter(change => (files.get(change.id) ?? null) !== change.before).map(change => change.id);
    if (conflicts.length) return { conflicts };
    for (const { id, after } of changes) {
      if (after === null) files.delete(id);
      else files.set(id, after);
    }
    return { conflicts };
  });
  return { files, read, apply };
}

test('coalesces a turn and undoes edits, creation, and deletion without touching other files', async () => {
  const port = workspace([['edited', '2'], ['new', ''], ['other', 'owner']]);
  const receipt = createTurnChangeReceipt({ turnId: 'turn-1', changes: [
    { id: 'edited', before: '0', after: '1' },
    { id: 'new', before: null, after: '' },
    { id: 'deleted', before: 'restore', after: null },
    { id: 'edited', before: '1', after: '2' },
    { id: 'noop', before: 'a', after: 'a' },
  ] });
  expect(receipt).toEqual({ turnId: 'turn-1', changes: [
    { id: 'deleted', before: 'restore', after: null },
    { id: 'edited', before: '0', after: '2' },
    { id: 'new', before: null, after: '' },
  ] });
  const signal = new AbortController().signal;
  await expect(undoTurnChangeReceipt({ receipt, port }, { signal })).resolves.toEqual({ status: 'verified', conflicts: [] });
  expect(port.apply.mock.calls[0]?.[1]).toEqual({ signal });
  expect(Object.fromEntries(port.files)).toEqual({ edited: '0', deleted: 'restore', other: 'owner' });
});

test('reports all divergent, interleaved and unverified changes and writes nothing', async () => {
  const port = workspace([['gap', 'done'], ['unknown', 'done'], ['ok', 'done'], ['race', 'owner']]);
  const receipt = createTurnChangeReceipt({ turnId: 'turn-2', changes: [
    { id: 'gap', before: '', after: 'first' },
    { id: 'gap', before: 'owner edit', after: 'done' },
    { id: 'unknown', before: '', after: 'done', unverified: true },
    { id: 'race', before: '', after: 'done' },
    { id: 'missing', before: '', after: 'done' },
    { id: 'ok', before: '', after: 'done' },
  ] });
  await expect(undoTurnChangeReceipt({ receipt, port })).resolves.toEqual({
    status: 'unverified', conflicts: ['gap', 'missing', 'race', 'unknown'],
  });
  expect(port.apply).not.toHaveBeenCalled();
});

test('an incomplete turn or missing read cannot be treated as proof of absence', async () => {
  const port = workspace([]);
  const input = { turnId: 'turn-3', changes: [{ id: 'deleted', before: '', after: null }] };
  const receipt = createTurnChangeReceipt(input, { untrackedChanges: true });
  await expect(undoTurnChangeReceipt({ receipt, port })).resolves.toEqual({
    status: 'unverified', conflicts: [], untrackedChanges: true,
  });
  const partialPort = { ...port, read: async () => new Map<string, string | null>() };
  await expect(undoTurnChangeReceipt({ receipt: createTurnChangeReceipt(input), port: partialPort }))
    .resolves.toEqual({ status: 'unverified', conflicts: ['deleted'] });
  expect(port.apply).not.toHaveBeenCalled();
});

test('returns conditional apply conflicts when the workspace changes after the read', async () => {
  const port = workspace([['edit', 'done'], ['other', 'done']]);
  const read: TurnChangeUndoPort['read'] = async input => {
    const observed = await port.read(input);
    port.files.set('other', 'owner saved while reading');
    return observed;
  };
  const receipt = createTurnChangeReceipt({ turnId: 'turn-4', changes: [
    { id: 'edit', before: 'old', after: 'done' },
    { id: 'other', before: 'old', after: 'done' },
  ] });
  await expect(undoTurnChangeReceipt({ receipt, port: { ...port, read } }))
    .resolves.toEqual({ status: 'unverified', conflicts: ['other'] });
  expect(Object.fromEntries(port.files)).toEqual({ edit: 'done', other: 'owner saved while reading' });
});

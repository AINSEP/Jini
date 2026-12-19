import { expect, test, vi } from 'vitest';
import { InMemoryTokenStore } from '@jini-ai/core/gated-mutations';
import { createTurnChangeReceipt, createTurnDeleteUndoApproval, undoTurnChangeReceipt,
  type TurnChangeUndoPort, type TurnDeleteUndoGate } from '../index.js';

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

function createGate(): TurnDeleteUndoGate {
  return {
    scopeId: 'workspace', readPermission: 'artifact.read', mutatePermission: 'artifact.restore',
    crypto: globalThis.crypto,
    resolveActorClassIdentity: async ({ principalId }) => principalId,
    deps: {
      clock: { nowMs: () => 0 }, idGen: { newId: () => 'plan' },
      tokens: new InMemoryTokenStore({}), generateToken: () => 'confirmation', ttlSeconds: 60,
      authorize: async () => ({ allowed: true, reason: 'owner' }),
    },
  };
}

const owner = { principalId: 'owner', principalKind: 'user' } as const;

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
  await expect(undoTurnChangeReceipt({ receipt, port }, { signal })).resolves.toEqual({
    status: 'approval-required', deletedIds: ['deleted'],
  });
  expect(port.apply).not.toHaveBeenCalled();
  expect(Object.fromEntries(port.files)).toEqual({ edited: '2', new: '', other: 'owner' });

  const gate = createGate();
  const ceremony = createTurnDeleteUndoApproval({ receipt, port, gate });
  const preview = await ceremony.plan(owner);
  expect(preview).toEqual({ domain: 'turn-delete-undo', planId: 'plan', planHash: expect.stringMatching(/^[a-f0-9]{64}$/),
    turnId: 'turn-1', deletedIds: ['deleted'], affectedIds: ['deleted', 'edited', 'new'] });
  await expect(ceremony.confirm({ ...owner, principalKind: 'agent', ...preview })).rejects.toMatchObject({ reasonCode: 'USER_REQUIRED' });
  const { confirmationToken } = await ceremony.confirm({ ...owner, ...preview });
  expect(port.apply).not.toHaveBeenCalled();

  const approval = { gate, ...owner, confirmationToken };
  await expect(undoTurnChangeReceipt({ receipt, port }, { signal, approval })).resolves.toEqual({ status: 'verified', conflicts: [] });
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


test('a restoration token binds the scope and exact batch and may be redeemed only once', async () => {
  const port = workspace([]);
  const receipt = createTurnChangeReceipt({ turnId: 'turn', changes: [{ id: 'deleted', before: '', after: null }] });
  const gate = createGate();
  const ceremony = createTurnDeleteUndoApproval({ receipt, port, gate });
  const preview = await ceremony.plan(owner);
  const { confirmationToken } = await ceremony.confirm({ ...owner, ...preview });
  const approval = { gate, ...owner, confirmationToken };
  const changed = { ...receipt, changes: [{ id: 'deleted', before: 'other content', after: null }] };

  await expect(undoTurnChangeReceipt({ receipt, port }, { approval: { ...approval, gate: { ...gate, scopeId: 'other' } } }))
    .rejects.toMatchObject({ reasonCode: 'SCOPE_MISMATCH' });
  await expect(undoTurnChangeReceipt({ receipt: changed, port }, { approval })).rejects.toMatchObject({ code: 'PLAN_STALE' });
  expect(port.apply).not.toHaveBeenCalled();

  const results = await Promise.allSettled(Array.from({ length: 2 }, () => undoTurnChangeReceipt({ receipt, port }, { approval })));
  expect(results.filter(result => result.status === 'fulfilled')).toEqual([{ status: 'fulfilled', value: { status: 'verified', conflicts: [] } }]);
  expect(results.filter(result => result.status === 'rejected')).toEqual([
    { status: 'rejected', reason: expect.objectContaining({ message: 'confirmation token has already been redeemed' }) },
  ]);
  expect(port.apply).toHaveBeenCalledTimes(1);
  expect(port.files.get('deleted')).toBe('');
});

test('a deletion with unverified evidence cannot enter the approval ceremony', async () => {
  const port = workspace([]);
  const receipt = createTurnChangeReceipt({ turnId: 'turn', changes: [{ id: 'deleted', before: '', after: null, unverified: true }] });
  await expect(undoTurnChangeReceipt({ receipt, port })).resolves.toEqual({ status: 'unverified', conflicts: ['deleted'] });
  const ceremony = createTurnDeleteUndoApproval({ receipt, port, gate: createGate() });
  await expect(ceremony.plan(owner)).rejects.toMatchObject({ code: 'CONFLICT', conflicts: ['deleted'] });
  expect(port.apply).not.toHaveBeenCalled();
});

import { expect, it } from 'vitest';
import { createNativeTurnCapture, planTurnUndo } from '../index.js';

function captureTurn() {
  const capture = createNativeTurnCapture({ turnId: 'turn', initial: { files: { 'edit.txt': 'old' }, generation: 1 } });
  capture.observe({ toolUseId: 'tool', evidence: [
    { kind: 'verified', path: 'edit.txt', after: 'new' },
    { kind: 'verified', path: 'created.txt', after: 'created' },
  ] });
  const source = { files: { 'edit.txt': 'new', 'created.txt': 'created' }, generation: 2 };
  capture.checkpoint({ source, canAttribute: true, pendingShell: false });
  return { capture, source };
}

it('restores edits and keeps a created file pending separate deletion', () => {
  const { capture, source } = captureTurn();
  const receipt = capture.finish({ source });
  const current = new Map(Object.entries(source.files));
  const plan = planTurnUndo({ receipt, current });
  expect(plan).toEqual({ status: 'ready',
    writes: [{ path: 'edit.txt', before: 'new', after: 'old' }], needsDelete: ['created.txt'] });
  if (plan.status !== 'ready') throw new Error('Expected a restore batch');
  for (const write of plan.writes) current.set(write.path, write.after);
  expect([...current]).toEqual([['edit.txt', 'old'], ['created.txt', 'created']]);
  expect(planTurnUndo({ receipt, current })).toEqual({ status: 'blocked', conflicts: ['edit.txt'] });
});

it('blocks the entire batch when a competing edit touches the recorded state', () => {
  const { capture, source } = captureTurn();
  const later = { generation: 3, files: { ...source.files, 'edit.txt': 'competing' } };
  capture.checkpoint({ source: later, canAttribute: false, pendingShell: false });
  const current = new Map(Object.entries(later.files));
  const receipt = capture.finish({ source: later });
  expect(receipt.changes.find(change => change.id === 'edit.txt')).toEqual({
    id: 'edit.txt', before: 'old', after: 'new', interleaved: true,
  });
  expect(planTurnUndo({ receipt, current })).toEqual({ status: 'blocked', conflicts: ['edit.txt'] });
  expect([...current]).toEqual([['edit.txt', 'competing'], ['created.txt', 'created']]);
});

it('closes a capture with a failed final read and ignores late results', () => {
  const { capture, source } = captureTurn();
  const receipt = capture.finish({ source: undefined });
  capture.observe({ toolUseId: 'late', evidence: [{ kind: 'verified', path: 'late.txt', after: 'late' }] });
  expect(capture.finish({ source })).toBe(receipt);
  expect(planTurnUndo({ receipt, current: new Map(Object.entries(source.files)) })).toEqual({
    status: 'blocked', conflicts: [], untracked: true,
  });
});

it('advances the host baseline and records each committed batch only for its author', () => {
  const initial = { generation: 1, files: { shared: 'old', unrelated: 'original' } };
  const first = createNativeTurnCapture({ turnId: 'first', initial });
  const second = createNativeTurnCapture({ turnId: 'second', initial });
  const own = { generation: 2, files: { ...initial.files, shared: 'first write' } };
  const owner = { generation: 3, files: { ...own.files, unrelated: 'owner write' } };
  const other = { generation: 4, files: { ...owner.files, shared: 'second write' } };
  for (const capture of [first, second]) {
    const checkpoint = { canAttribute: false, pendingShell: false };
    capture.committed({ ...checkpoint, before: initial, source: own, authorTurnId: 'first' });
    capture.committed({ ...checkpoint, before: own, source: owner });
    capture.committed({ ...checkpoint, before: owner, source: other, authorTurnId: 'second' });
    capture.committed({ ...checkpoint, before: initial, source: own, authorTurnId: 'first' });
  }
  expect(first.finish({ source: other }).changes).toEqual([
    { id: 'shared', before: 'old', after: 'first write', interleaved: true },
  ]);
  expect(second.finish({ source: other }).changes).toEqual([
    { id: 'shared', before: 'first write', after: 'second write', interleaved: true },
  ]);
});

it('retains unverified tool bytes across a competing final read', () => {
  const capture = createNativeTurnCapture({ turnId: 'turn', initial: { generation: 1, files: { edit: 'old' } } });
  capture.checkpoint({ source: { generation: 1, files: { edit: 'old' } }, canAttribute: true, pendingShell: false });
  capture.observe({ toolUseId: 'later', evidence: [{ kind: 'unverified', path: 'edit', after: 'patch' }] });
  const receipt = capture.finish({
    source: { generation: 2, files: { edit: 'foreign', owner: 'save' } }, canAttribute: false,
  });
  expect(receipt.changes).toEqual([{ id: 'edit', before: 'old', after: 'patch', unverified: true, interleaved: true }]);
});

it('does not replace a checkpointed after-state with bytes from a later read alone', () => {
  const { capture, source } = captureTurn();
  const later = { generation: 3, files: { ...source.files, 'edit.txt': 'replacement' } };
  const receipt = capture.finish({ source: later });
  expect(receipt.changes).toEqual([
    { id: 'created.txt', before: null, after: 'created' },
    { id: 'edit.txt', before: 'old', after: 'new', interleaved: true },
  ]);
  expect(planTurnUndo({ receipt, current: new Map(Object.entries(later.files)) })).toEqual({
    status: 'blocked', conflicts: ['edit.txt'],
  });
});

it('previews immutable path provenance and undo without closing the turn', () => {
  const initial = { generation: 0, files: { edited: 'before' } };
  const first = { generation: 1, files: { edited: 'after', added: 'new' } };
  const capture = createNativeTurnCapture({ initial, turnId: 'turn-preview' });
  capture.committed({ before: initial, source: first, authorTurnId: 'turn-preview', canAttribute: true, pendingShell: false });
  const snapshot = capture.preview();
  expect(snapshot).toMatchObject({ createdPaths: ['added'], changedPaths: ['edited'], undoAvailable: true });
  expect(Object.isFrozen(snapshot.createdPaths)).toBe(true);
  const later = { generation: 2, files: { ...first.files, edited: 'foreign' } };
  capture.committed({ before: first, source: later, canAttribute: false, pendingShell: false });
  expect(capture.preview()).toMatchObject({ changedPaths: ['edited'], undoAvailable: false });
  expect(snapshot.receipt.changes.find(change => change.id === 'edited')).toEqual({ id: 'edited', before: 'before', after: 'after' });
  expect(capture.finish({ source: later })).toEqual(capture.preview().receipt);
});

it('never returns a deletion for an approved unverified creation', () => {
  const { capture, source } = captureTurn();
  const original = capture.finish({ source });
  const receipt = { ...original, changes: original.changes.map(change => ({ ...change, unverified: true as const })) };
  const current = new Map(Object.entries(source.files));
  expect(planTurnUndo({ receipt, current, approvedUnverifiedPaths: ['edit.txt', 'created.txt'] }))
    .toMatchObject({ status: 'blocked', conflicts: ['created.txt'] });
});

it('lets the host restore or block unverified edits with current content checks', () => {
  const { capture, source } = captureTurn();
  const original = capture.finish({ source });
  const receipt = { ...original, changes: [{ id: 'edit.txt', before: 'old', after: 'new', unverified: true as const }] };
  const current = new Map(Object.entries(source.files));
  expect(planTurnUndo({ receipt, current }).status).toBe('confirm');
  expect(planTurnUndo({ receipt, current, unverifiedPolicy: 'block' }).status).toBe('blocked');
  expect(planTurnUndo({ receipt, current, unverifiedPolicy: 'restore' }).status).toBe('ready');
  current.set('edit.txt', 'other');
  expect(planTurnUndo({ receipt, current, unverifiedPolicy: 'restore' }).status).toBe('blocked');
});

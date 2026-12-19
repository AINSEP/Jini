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
  expect(planTurnUndo({ receipt: capture.finish({ source: later }), current })).toEqual({ status: 'blocked', conflicts: ['edit.txt'] });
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

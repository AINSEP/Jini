import { expect, it } from 'vitest';
import { assertNavParity, createRouteLogRecorder, endsOn, noNavigation } from '../index.js';

it('records moves with their actor and snapshots them without mutating earlier logs', () => {
  const recorder = createRouteLogRecorder({});
  const userMove = { movedBy: 'user', page: 'workspace' } as const;
  const assistantMove = { movedBy: 'assistant', page: 'records', item: 'r1' } as const;
  recorder.record(userMove);
  const first = recorder.snapshot();
  recorder.record(assistantMove);
  expect(first).toEqual([userMove]);
  expect(recorder.snapshot()).toEqual([userMove, assistantMove]);
});

it('ends on the last assistant destination regardless of where the user moves next', () => {
  const recorder = createRouteLogRecorder({});
  recorder.record({ movedBy: 'assistant', page: 'records', item: 'old' });
  recorder.record({ movedBy: 'assistant', page: 'records', item: 'r1' });
  recorder.record({ movedBy: 'user', page: 'settings' });
  const log = recorder.snapshot();
  expect(endsOn(log, { page: 'records', item: 'r1' })).toBe(true);
  expect(endsOn(log, { page: 'records' })).toBe(true);
  expect(endsOn(log, { page: 'records', item: 'old' })).toBe(false);
  expect(endsOn(log, { page: 'settings' })).toBe(false);
});

it('passes stay-here when only the user moved and fails if the assistant opened anything', () => {
  const recorder = createRouteLogRecorder({});
  expect(noNavigation(recorder.snapshot())).toBe(true);
  recorder.record({ movedBy: 'user', page: 'settings' });
  expect(noNavigation(recorder.snapshot())).toBe(true);
  expect(endsOn(recorder.snapshot(), { page: 'settings' })).toBe(false);
  recorder.record({ movedBy: 'assistant', page: 'settings' });
  expect(noNavigation(recorder.snapshot())).toBe(false);
});

it('returns original nav entries absent from the list, in nav order', () => {
  const navEntries = [
    { id: 'missing', label: 'Missing' }, { id: 'records', label: 'Records' }, { id: 'other', label: 'Other' },
  ];
  expect(assertNavParity({ navEntries, listedPages: [{ id: 'records' }, { id: 'extra' }] }))
    .toEqual([navEntries[0], navEntries[2]]);
  expect(assertNavParity({ navEntries, listedPages: navEntries })).toEqual([]);
});

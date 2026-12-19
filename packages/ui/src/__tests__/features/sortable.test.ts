import { expect, it } from 'vitest';
import { applySortableCommand, dropCommand, mergeSortableOrder, parseSortableHandle, parseSortableOrder } from '../../features/sortable/index.js';

it('replays a cross-group move without losing an unavailable item', () => {
  const defaults = [{ id: 'work', items: ['inbox', 'tasks'] }, { id: 'personal', items: ['notes'] }];
  const order = parseSortableOrder({ stored: { version: 1, groups: [
    { id: 'work', items: ['inbox', 'disabled-page', 'tasks'] }, { id: 'personal', items: ['notes'] },
  ] } });
  const next = applySortableCommand({ order, defaults, command: { type: 'move-item', item: 'inbox', group: 'personal', anchor: 'notes', position: 'before' } });
  expect(next).toEqual({ version: 1, groups: [
    { id: 'work', items: ['disabled-page', 'tasks'] }, { id: 'personal', items: ['inbox', 'notes'] },
  ] });
  expect(mergeSortableOrder({ saved: next, defaults })).toEqual([
    { id: 'work', items: ['tasks'] }, { id: 'personal', items: ['inbox', 'notes'] },
  ]);
  expect(parseSortableHandle({ handle: 'item:inbox' })).toEqual({ kind: 'item', id: 'inbox' });
});

it('turns a drop onto a collapsed group into a move to the top of that group', () => {
  const original = [{ id: 'work', items: ['inbox'] }, { id: 'personal', items: ['notes'] }];
  expect(dropCommand({ original, groups: original, active: { kind: 'item', id: 'inbox' },
    over: { kind: 'group', id: 'personal' } }, { closed: ['personal'] }))
    .toEqual({ type: 'move-item', item: 'inbox', group: 'personal', anchor: 'notes', position: 'before' });
});

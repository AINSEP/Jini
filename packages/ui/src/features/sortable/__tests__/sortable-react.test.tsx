import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { emptySortableOrder } from '../index.js';
import { SortableGroup, SortableGroups, SortableItem } from '../react/index.js';

it('reports the keyboard move as a reusable command without replacing host row content', () => {
  const onOrderChange = vi.fn();
  render(<SortableGroups order={emptySortableOrder()} label="Pages" onOrderChange={onOrderChange}>
    <SortableGroup id="work" label="Work" header={<h2>Work</h2>}>
      <SortableItem id="inbox" label="Inbox"><a href="/inbox">Inbox</a></SortableItem>
      <SortableItem id="tasks" label="Tasks"><a href="/tasks">Tasks</a></SortableItem>
    </SortableGroup>
  </SortableGroups>);
  const item = screen.getByRole('link', { name: 'Inbox' });
  expect(item).toHaveAttribute('href', '/inbox');
  expect(item.closest('[data-part="item"]')).toHaveAttribute('data-handle', 'item:inbox');
  fireEvent.keyDown(item, { key: 'ArrowDown', altKey: true });
  expect(onOrderChange).toHaveBeenCalledExactlyOnceWith({ version: 1, groups: [{ id: 'work', items: ['tasks', 'inbox'] }] }, {
    command: { type: 'move-item', group: 'work', item: 'inbox', anchor: 'tasks', position: 'after' },
  });
});

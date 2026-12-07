import { fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import * as sortable from '../index.js';
import { useSortableNav } from '../react/context.js';
import { SortableGroup, SortableGroups, SortableItem } from '../react/index.js';

it('reports the keyboard move as a reusable command without replacing host row content', () => {
  const onOrderChange = vi.fn();
  render(<SortableGroups order={sortable.emptySortableOrder()} label="Pages" onOrderChange={onOrderChange}>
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

it('adds sortable ARIA without losing the host link attributes on unmount', () => {
  const view = render(<SortableGroups order={sortable.emptySortableOrder()} label="Pages" onOrderChange={vi.fn()}>
    <SortableGroup id="work" label="Work" header={<h2>Work</h2>}>
      <SortableItem id="inbox" label="Inbox">
        <a href="/inbox" aria-describedby="inbox-help" aria-keyshortcuts="Alt+I">Inbox</a>
        <span id="inbox-help">Opens unread messages</span>
      </SortableItem>
    </SortableGroup>
  </SortableGroups>);
  const link = screen.getByRole('link', { name: 'Inbox' });
  const description = link.getAttribute('aria-describedby');
  const shortcuts = link.getAttribute('aria-keyshortcuts');
  view.unmount();
  expect(link).toHaveAttribute('aria-describedby', 'inbox-help');
  expect(link).toHaveAttribute('aria-keyshortcuts', 'Alt+I');
  expect(description).toMatch(/^inbox-help \S+$/);
  expect(shortcuts).toBe('Alt+I Shift+F10 Alt+ArrowUp Alt+ArrowDown');
});

function ReplacingInboxLink() {
  const [replaced, setReplaced] = useState(false);
  return <a key={String(replaced)} href="/inbox" aria-describedby="inbox-help" aria-keyshortcuts="Alt+I"
    onClick={(event) => { event.preventDefault(); setReplaced(true); }}>
    {replaced ? 'New inbox link' : 'Inbox'}
  </a>;
}

it('moves sortable ARIA to the new link when host state replaces the focusable node', async () => {
  render(<SortableGroups order={sortable.emptySortableOrder()} label="Pages" onOrderChange={vi.fn()}>
    <SortableGroup id="work" label="Work" header={<h2>Work</h2>}>
      <SortableItem id="inbox" label="Inbox"><ReplacingInboxLink /></SortableItem>
    </SortableGroup>
  </SortableGroups>);
  const firstLink = screen.getByRole('link', { name: 'Inbox' });
  const description = firstLink.getAttribute('aria-describedby');
  expect(description).toMatch(/^inbox-help \S+$/);

  fireEvent.click(firstLink);
  const newLink = screen.getByRole('link', { name: 'New inbox link' });
  expect(newLink).not.toBe(firstLink);
  await waitFor(() => expect(newLink).toHaveAttribute('aria-describedby', description));
  expect(newLink).toHaveAttribute('aria-keyshortcuts', 'Alt+I Shift+F10 Alt+ArrowUp Alt+ArrowDown');
  expect(firstLink).toHaveAttribute('aria-describedby', 'inbox-help');
  expect(firstLink).toHaveAttribute('aria-keyshortcuts', 'Alt+I');
});

it('removes only sortable ARIA tokens on cleanup after the host appends its own', () => {
  const view = render(<SortableGroups order={sortable.emptySortableOrder()} label="Pages" onOrderChange={vi.fn()}>
    <SortableGroup id="work" label="Work" header={<h2>Work</h2>}>
      <SortableItem id="inbox" label="Inbox">
        <a href="/inbox" aria-describedby="inbox-help" aria-keyshortcuts="Alt+I Shift+F10">Inbox</a>
      </SortableItem>
    </SortableGroup>
  </SortableGroups>);
  const link = screen.getByRole('link', { name: 'Inbox' });
  const description = link.getAttribute('aria-describedby');
  const shortcuts = link.getAttribute('aria-keyshortcuts');
  expect(description).toMatch(/^inbox-help \S+$/);

  link.setAttribute('aria-describedby', `${description} host-status`);
  link.setAttribute('aria-keyshortcuts', `${shortcuts} Alt+H`);
  view.unmount();

  expect(link).toHaveAttribute('aria-describedby', 'inbox-help host-status');
  expect(link).toHaveAttribute('aria-keyshortcuts', 'Alt+I Shift+F10 Alt+H');
  expect(shortcuts).toBe('Alt+I Shift+F10 Alt+ArrowUp Alt+ArrowDown');
});

it('ignores a command for a stale row but propagates an unexpected application error', () => {
  const onOrderChange = vi.fn();
  const { result } = renderHook(() => useSortableNav().commit, { wrapper: ({ children }) => (
    <SortableGroups order={sortable.emptySortableOrder()} label="Pages" onOrderChange={onOrderChange}>
      <SortableGroup id="work" label="Work" header={children} />
    </SortableGroups>
  ) });
  const target = { kind: 'group', id: 'work' } as const;
  result.current({ type: 'move-group', group: 'work', anchor: 'missing', position: 'after' }, target);
  expect(onOrderChange).not.toHaveBeenCalled();

  const failure = new TypeError('Unexpected move failure');
  const apply = vi.spyOn(sortable, 'applySortableCommand').mockImplementationOnce(() => { throw failure; });
  try {
    expect(() => result.current({ type: 'reset' }, target)).toThrow(failure);
    expect(onOrderChange).not.toHaveBeenCalled();
  } finally {
    apply.mockRestore();
  }
});

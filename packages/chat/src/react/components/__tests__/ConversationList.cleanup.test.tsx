// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { ConversationList, defaultConversationListHooks } from '../ConversationList.js';

it('pin toggles through props', async () => {
  const onTogglePin = vi.fn();
  render(<ConversationList hooks={defaultConversationListHooks} conversations={[{ id: 'a', title: 'A' }, { id: 'b', title: 'B', pinned: true }]} activeConversationId={null} onSelect={vi.fn()} onCreate={vi.fn()} onTogglePin={onTogglePin} />);
  await userEvent.click(screen.getByTestId('conversation-trigger'));
  expect(screen.getAllByTestId(/conversation-item-/).map(row => row.dataset.testid)).toEqual(['conversation-item-b', 'conversation-item-a']);
  await userEvent.click(screen.getByRole('button', { name: 'Unpin B' }));
  expect(onTogglePin).toHaveBeenCalledWith({ id: 'b', pinned: false });
  expect(screen.getByRole('button', { name: 'Unpin B' })).toBeTruthy();
});
it('selection emits ids', async () => {
  const onSelectionChange = vi.fn();
  render(<ConversationList hooks={defaultConversationListHooks} conversations={[{ id: 'a', title: 'A' }, { id: 'b', title: 'B', pinned: true }, { id: 'c', title: 'C' }]} activeConversationId={null} onSelect={vi.fn()} onCreate={vi.fn()} selectable selectedIds={['b']} onSelectionChange={onSelectionChange} />);
  await userEvent.click(screen.getByTestId('conversation-trigger'));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select B' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select C' }), { shiftKey: true });
  expect(onSelectionChange).toHaveBeenLastCalledWith({ ids: ['b', 'a', 'c'] });
});
it('selection is keyboard reachable', async () => {
  const onSelectionChange = vi.fn(), user = userEvent.setup();
  render(<ConversationList hooks={defaultConversationListHooks} conversations={[{ id: 'a', title: 'A' }]} activeConversationId={null} onSelect={vi.fn()} onCreate={vi.fn()} selectable selectedIds={[]} onSelectionChange={onSelectionChange} />);
  await user.click(screen.getByTestId('conversation-trigger'));
  const checkbox = screen.getByRole('checkbox', { name: 'Select A' });
  checkbox.focus();
  expect(document.activeElement).toBe(checkbox);
  await user.keyboard(' ');
  expect(onSelectionChange).toHaveBeenCalledWith({ ids: ['a'] });
});
it('uses injected hooks', async () => {
  const useT = vi.fn(() => (text: string) => text);
  const useConversationListView = vi.fn(defaultConversationListHooks.useConversationListView);
  render(<ConversationList hooks={{ useT, useConversationListView }} conversations={[]} activeConversationId={null} onSelect={vi.fn()} onCreate={vi.fn()} />);
  expect(useT).toHaveBeenCalled();
  expect(useConversationListView).toHaveBeenCalled();
});

it('an untitled chat is named Untitled on its select and pin controls, and is unselected while the host has no selection', () => {
  const onTogglePin = vi.fn();
  render(<ConversationList hooks={defaultConversationListHooks} conversations={[{ id: 'u', title: null }]} activeConversationId={null} onSelect={vi.fn()} onCreate={vi.fn()} onTogglePin={onTogglePin} selectable onSelectionChange={vi.fn()} />);
  fireEvent.click(screen.getByTestId('conversation-trigger'));
  expect(screen.getByRole('checkbox', { name: 'Select Untitled' }).getAttribute('aria-checked')).toBe('false');
  fireEvent.click(screen.getByRole('button', { name: 'Pin Untitled' }));
  expect(onTogglePin).toHaveBeenCalledExactlyOnceWith({ id: 'u', pinned: true });
});

it('pin is a small icon button with a Pin / Unpin tooltip, outline until pinned and filled once pinned', async () => {
  render(<ConversationList hooks={defaultConversationListHooks} conversations={[{ id: 'a', title: 'A' }, { id: 'b', title: 'B', pinned: true }]} activeConversationId={null} onSelect={vi.fn()} onCreate={vi.fn()} onTogglePin={vi.fn()} />);
  await userEvent.click(screen.getByTestId('conversation-trigger'));
  const pin = screen.getByRole('button', { name: 'Pin A' });
  expect(pin.textContent).toBe('');
  expect(pin.className).toBe('jini-conv-item-pin');
  expect(pin.getAttribute('title')).toBe('Pin');
  expect(pin.querySelector('svg')?.getAttribute('fill')).toBe('none');
  const unpin = screen.getByRole('button', { name: 'Unpin B' });
  expect(unpin.textContent).toBe('');
  expect(unpin.className).toBe('jini-conv-item-pin jini-conv-item-pin--pinned');
  expect(unpin.getAttribute('title')).toBe('Unpin');
  expect(unpin.querySelector('svg')?.getAttribute('fill')).toBe('currentColor');
  expect(screen.queryByText('Pin')).toBeNull();
  expect(screen.queryByText('Unpin')).toBeNull();
});

it('row icon buttons share the pin tooltip treatment and sit together after the title', async () => {
  render(<ConversationList hooks={defaultConversationListHooks} conversations={[{ id: 'a', title: 'A' }]} activeConversationId={null} onSelect={vi.fn()} onCreate={vi.fn()} onTogglePin={vi.fn()} onRename={vi.fn()} onDelete={vi.fn()} />);
  await userEvent.click(screen.getByTestId('conversation-trigger'));
  expect(screen.getByRole('button', { name: 'Rename chat' }).getAttribute('title')).toBe('Rename chat');
  const more = screen.getByRole('button', { name: 'More actions A' });
  expect(more).toHaveAttribute('title', 'More actions');
  more.focus();
  await userEvent.keyboard('{Enter}');
  const remove = screen.getByRole('menuitem', { name: 'Delete conversation' });
  expect(remove).toHaveAttribute('title', 'Delete conversation');
  expect(remove).toHaveFocus();
  await userEvent.keyboard('{Escape}');
  expect(more).toHaveFocus();
  expect(more).toHaveAttribute('aria-expanded', 'false');
  expect(remove).not.toBeInTheDocument();
  const row = screen.getByTestId('conversation-item-a');
  expect([...row.children].map(child => child.className)).toEqual(['jini-conv-item-select', 'jini-conv-item-pin', 'jini-conv-item-rename', 'jini-conv-item-actions']);
});

it('the select tick is a styled checkbox control, and the host selection actions sit at the foot of the menu only while ticking', async () => {
  const props = { hooks: defaultConversationListHooks, conversations: [{ id: 'a', title: 'A' }], activeConversationId: null, onSelect: vi.fn(), onCreate: vi.fn(),
    selectedIds: [], onSelectionChange: vi.fn(), selectionActions: <button type="button">Delete selected (0)</button> };
  const view = render(<ConversationList {...props} selectable />);
  await userEvent.click(screen.getByTestId('conversation-trigger'));
  expect(screen.getByRole('checkbox', { name: 'Select A' }).className).toBe('jini-conv-item-check');
  const actions = screen.getByTestId('conversation-selection-actions');
  expect(actions.className).toBe('jini-conv-selection-actions');
  expect(actions.textContent).toBe('Delete selected (0)');
  expect(actions.previousElementSibling?.getAttribute('data-testid')).toBe('conversation-list');
  view.rerender(<ConversationList {...props} selectable={false} />);
  expect(screen.queryByTestId('conversation-selection-actions')).toBeNull();
});

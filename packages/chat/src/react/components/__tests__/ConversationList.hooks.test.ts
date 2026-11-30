import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useConversationListView } from '../ConversationList.hooks.js';

it('ignores rename and delete requests when the host offers neither capability', () => {
  const item = { id: 'retained', title: 'Keep this conversation' };
  const confirmDelete = vi.fn(() => true);
  const { result, unmount } = renderHook(() => useConversationListView({
    savedConversations: [item], activeConversationId: 'retained', onSelect: vi.fn(), onCreate: vi.fn(),
    onRename: undefined, onDelete: undefined, onSearch: undefined, confirmDelete, emptyState: undefined, t: key => key,
  }));
  act(() => {
    result.current.startRename('retained');
    result.current.requestDelete(item);
  });
  expect(result.current.editingId).toBeNull();
  expect(result.current.conversations).toEqual([item]);
  expect(confirmDelete).not.toHaveBeenCalled();
  unmount();
});

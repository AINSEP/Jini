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

it.each(['desktop', 'site'] as const)('ignores an absent %s creation action without closing or falling back', (kind) => {
  const onCreate = vi.fn();
  const { result, unmount } = renderHook(() => useConversationListView({
    savedConversations: [], activeConversationId: null, onSelect: vi.fn(), onCreate,
    onRename: undefined, onDelete: undefined, onSearch: undefined, confirmDelete: undefined,
    emptyState: undefined, t: key => key,
  }));
  try {
    act(() => result.current.setOpen(true));
    expect(result.current.open).toBe(true);
    act(() => result.current.createForKind({ kind }));
    expect(result.current.open).toBe(true);
    expect(onCreate).not.toHaveBeenCalled();
    expect(result.current.conversations).toEqual([]);
  } finally { unmount(); }
});

it.each(['desktop', 'site'] as const)('rechecks a host-disabled %s action before allowing creation after a grant change', (kind) => {
  const onCreate = vi.fn();
  const desktop = vi.fn();
  const site = vi.fn();
  const { result, rerender, unmount } = renderHook(({ disabled }: { disabled: boolean }) => useConversationListView({
    savedConversations: [], activeConversationId: null, onSelect: vi.fn(), onCreate,
    creationActions: { desktop: { onCreate: desktop, disabled: kind === 'desktop' && disabled }, site: { onCreate: site, disabled: kind === 'site' && disabled } },
    onRename: undefined, onDelete: undefined, onSearch: undefined, confirmDelete: undefined,
    emptyState: undefined, t: key => key,
  }), { initialProps: { disabled: true } });
  try {
    act(() => result.current.setOpen(true));
    act(() => result.current.createForKind({ kind }));
    expect(result.current.open).toBe(true);
    expect(desktop).not.toHaveBeenCalled();
    expect(site).not.toHaveBeenCalled();
    expect(onCreate).not.toHaveBeenCalled();

    rerender({ disabled: false });
    act(() => result.current.createForKind({ kind }));
    expect(result.current.open).toBe(false);
    expect(desktop.mock.calls).toEqual(kind === 'desktop' ? [[]] : []);
    expect(site.mock.calls).toEqual(kind === 'site' ? [[]] : []);
    expect(onCreate).not.toHaveBeenCalled();
  } finally { unmount(); }
});

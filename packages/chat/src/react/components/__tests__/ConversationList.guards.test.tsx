import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useConversationListView } from '../ConversationList.hooks.js';
import type { ConversationCreationActions } from '../ConversationList.js';

afterEach(cleanup);

const item = { id: 'saved', title: 'Saved conversation' };
const defaults = {
  savedConversations: [item], activeConversationId: 'saved', onSelect: () => {}, onCreate: () => {},
  onRename: undefined, onDelete: undefined, onSearch: undefined, confirmDelete: undefined,
  emptyState: undefined, t: (key: string) => key,
};

it('does not start editing when the host has no rename capability', () => {
  const { result } = renderHook(() => useConversationListView(defaults));
  act(() => result.current.startRename('saved'));
  expect(result.current.editingId).toBeNull();
  expect(result.current.active).toEqual(item);
  expect(result.current.visible).toEqual([item]);
});

it('does not ask for deletion confirmation when the host cannot delete', () => {
  const confirmDelete = vi.fn(() => true);
  const { result } = renderHook(() => useConversationListView({ ...defaults, confirmDelete }));
  act(() => result.current.requestDelete(item));
  expect(confirmDelete).not.toHaveBeenCalled();
  expect(result.current.visible).toEqual([item]);
  expect(result.current.active).toEqual(item);
});

it.each(['no-actions', 'disabled'] as const)(
  'keeps the switcher open and never falls back to generic creation for %s', async mode => {
    const onCreate = vi.fn();
    const onCreateSite = vi.fn();
    const onCreateDesktop = vi.fn();
    const creationActions: ConversationCreationActions | undefined = mode === 'no-actions' ? undefined : {
      desktop: { onCreate: onCreateDesktop }, site: { disabled: true, onCreate: onCreateSite },
    };
    const { result, rerender } = renderHook(({ actions }) => useConversationListView({
      ...defaults, onCreate, ...(actions === undefined ? {} : { creationActions: actions }),
    }), { initialProps: { actions: creationActions } });
    result.current.rootRef.current = document.createElement('div');
    act(() => result.current.setOpen(true));
    act(() => result.current.createForKind({ kind: 'site' }));
    expect(result.current.open).toBe(true);
    expect(onCreate).not.toHaveBeenCalled();
    expect(onCreateSite).not.toHaveBeenCalled();
    // The same view may gain a capability after host configuration changes.
    rerender({ actions: { desktop: { onCreate: onCreateDesktop }, site: { disabled: false, onCreate: onCreateSite } } });
    await act(async () => { result.current.createForKind({ kind: 'site' }); });
    expect(onCreateSite).toHaveBeenCalledExactlyOnceWith();
    expect(onCreate).not.toHaveBeenCalled();
    expect(onCreateDesktop).not.toHaveBeenCalled();
    expect(result.current.open).toBe(false);
  },
);

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import type { Logger } from '@jini-ai/core/primitives';
import { runChatHostEffect } from '../hooks/run-chat-host-effect.js';
import type { ConversationListProps } from './ConversationList.js';
import type { useT } from '../hooks/context.js';
import { stripConversationTitleMarkdown } from '../../core/persistence/title.js';
import type { ConversationListItem } from './ConversationList.js';

/** Project saved/search titles for presentation without renaming durable conversations.
 * The switcher has no prompt or title provenance, so keep wording and casing while stripping
 * markup through the same owner as the panel title. Caller arrays and objects stay untouched.
 * @param input.conversations - The loaded conversations.
 * @param input.serverResults - Optional server search results, or null before a response.
 * @returns Plain-text display lists and raw titles for lossless editing. Hosts ellipsize rows in CSS.
 * @complexity O(n + sum(t²)) worst-case cleanup time; O(n + sum(t)) space for n items of length t.
 */
export function useConversationListTitles({ conversations, serverResults }: {
  conversations: ConversationListItem[]; serverResults: ConversationListItem[] | null;
}, _options = {}): {
  conversations: ConversationListItem[]; serverResults: ConversationListItem[] | null;
  rawTitles: ReadonlyMap<string, string | null>;
} {
  return useMemo(() => {
    const rawTitles = new Map<string, string | null>();
    const display = (items: ConversationListItem[]) => items.map(item => ({
      ...item, title: item.title === null ? null : stripConversationTitleMarkdown({ text: item.title }) || null,
    }));
    // Search results can contain unloaded rows or newer titles for loaded ids; visible results win.
    for (const item of conversations) rawTitles.set(item.id, item.title);
    for (const item of serverResults ?? []) rawTitles.set(item.id, item.title);
    return { conversations: display(conversations), serverResults: serverResults === null ? null : display(serverResults), rawTitles };
  }, [conversations, serverResults]);
}

/**
 * How long a click waits to see whether it is really the first half of a double-click.
 *
 * Covers the common OS double-click window, including deliberate clicks 300ms apart.
 */
const DOUBLE_CLICK_GRACE_MS = 500;

type ConversationListInput = {
  savedConversations: ConversationListProps['conversations'];
  activeConversationId: ConversationListProps['activeConversationId'];
  onSelect: ConversationListProps['onSelect'];
  onCreate: ConversationListProps['onCreate'];
  onDelete: ConversationListProps['onDelete'];
  creationActions?: ConversationListProps['creationActions'];
  onRename: ConversationListProps['onRename'];
  onSearch: ConversationListProps['onSearch'];
  confirmDelete: ConversationListProps['confirmDelete'];
  emptyState: ConversationListProps['emptyState'];
  t: ReturnType<typeof useT>;
};
type ReportOption = { report?: Pick<Logger, 'error'> | undefined };

function useDelayedConversationSelection({ onSelect, setOpen }: Pick<ConversationListInput, 'onSelect'> & {
  setOpen: (value: boolean) => void;
}) {
  /**
   * Pending single-click selection, held so a double-click can cancel it.
   *
   * A double-click always delivers its first `click` too, so selecting immediately would close
   * the menu out from under the rename editor — the row would be selected and the switcher shut
   * before `dblclick` ever arrived. Open Design's original switcher has exactly this bug. The
   * delay is only perceptible if you are looking for it, and it costs nothing but a timer.
   */
  const pendingSelectRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelPendingSelect = useCallback(() => {
    if (pendingSelectRef.current === null) return;
    clearTimeout(pendingSelectRef.current);
    pendingSelectRef.current = null;
  }, []);

  // A timer that fires after unmount would call `setOpen` on a dead component.
  useEffect(() => cancelPendingSelect, [cancelPendingSelect]);

  const scheduleSelect = (id: string) => {
    cancelPendingSelect();
    pendingSelectRef.current = setTimeout(() => {
      pendingSelectRef.current = null;
      onSelect(id);
      setOpen(false);
    }, DOUBLE_CLICK_GRACE_MS);
  };
  return { scheduleSelect, cancelPendingSelect };
}

/** Only rendered conversation buttons take part; host controls own their keys.
 * Arrows inside the rename field belong to its text cursor. */
function rowWalkStart({ list, from }: { list: HTMLElement; from: EventTarget | null }): HTMLElement | null {
  if (!(from instanceof HTMLButtonElement) || !list.contains(from)) return null;
  return from.closest('.jini-conv-item')?.querySelector('.jini-conv-item-select') ?? null;
}

/** Up/Down walk the chat rows; Up from the first row returns to the search field. Null: not ours to handle. */
function arrowTarget({ root, key, from }: { root: HTMLElement; key: 'ArrowDown' | 'ArrowUp'; from: EventTarget | null }): HTMLElement | null {
  const list = root.querySelector<HTMLElement>(':scope > .jini-conv-menu > .jini-conv-list');
  if (!list || !from) return null;
  const search = root.querySelector<HTMLElement>(':scope > .jini-conv-menu > .jini-conv-search > input');
  const row = rowWalkStart({ list, from });
  // The opener keeps focus when the panel opens, so it can enter the results with an arrow.
  const trigger = root.querySelector(':scope > .jini-conv-trigger');
  if (from !== search && from !== trigger && !row) return null;
  const rows = [...list.querySelectorAll<HTMLElement>('.jini-conv-item-select')];
  const index = row ? rows.indexOf(row) : -1;
  if (key === 'ArrowDown') return rows[Math.min(index + 1, rows.length - 1)] ?? null;
  return index > 0 ? rows[index - 1]! : search;
}

function useCloseConversationList({ open, rootRef, setOpen }: {
  open: boolean;
  rootRef: { current: HTMLDivElement | null };
  setOpen: (value: boolean) => void;
}): void {
  // Close on outside click / Escape. Registered only while open so a closed switcher costs
  // nothing on every document event.
  useEffect(() => {
    if (!open) return undefined;
    // The root div is committed before any effect runs, so it is never null here. Capturing it
    // (rather than reading the ref per event) keeps a late event during unmount, after React has
    // detached the ref but before this cleanup runs, measured against the real node.
    const root = rootRef.current as HTMLDivElement;
    function onPointerDown(event: MouseEvent) {
      if (!root.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      const { key } = event;
      if (key === 'Escape') setOpen(false);
      if (key !== 'ArrowDown' && key !== 'ArrowUp') return;
      const next = arrowTarget({ root, key, from: event.target });
      if (!next) return;
      event.preventDefault();
      next.focus();
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      // Closing removed the focused row or field, which leaves focus on the page body.
      if (document.activeElement === document.body) root.querySelector<HTMLElement>('.jini-conv-trigger')?.focus();
    };
  }, [open, rootRef, setOpen]);

}

function useConversationResults({
  onSearch, t, deferredQuery, conversations, serverResults, setServerResults,
}: Pick<ConversationListInput, 'onSearch' | 't'> & {
  deferredQuery: string;
  conversations: ConversationListItem[];
  serverResults: ConversationListItem[] | null;
  setServerResults: (results: ConversationListItem[] | null) => void;
}, { report }: ReportOption) {
  useEffect(() => {
    if (!onSearch) return undefined;
    if (!deferredQuery) {
      setServerResults(null);
      return undefined;
    }
    // `cancelled` guards the classic out-of-order response: a slow query for "a" resolving after
    // a fast one for "abc" would otherwise overwrite the newer, correct results.
    let cancelled = false;
    // A search failure just leaves the prior (possibly stale) results in place rather than
    // wiping the list — degraded, not wrong, so reporting the rejection is all that's warranted.
    void runChatHostEffect({ message: '[@jini-ai/chat] ConversationList onSearch host effect failed:', effect: () =>
      onSearch(deferredQuery).then((results) => {
        if (!cancelled) setServerResults(results);
      }),
    }, { report });
    return () => {
      cancelled = true;
    };
  }, [onSearch, deferredQuery, report, setServerResults]);

  const filtered = useMemo(() => {
    if (onSearch) return serverResults ?? conversations;
    const needle = deferredQuery.trim().toLocaleLowerCase();
    if (!needle) return conversations;
    return conversations.filter((c) =>
      (c.title ?? t('Untitled')).toLocaleLowerCase().includes(needle),
    );
  }, [onSearch, serverResults, conversations, deferredQuery, t]);

  const visible = useMemo(() => [...filtered].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))), [filtered]);
  return visible;
}

function useConversationListEdits({
  onRename, onDelete, confirmDelete, t, setEditingId, cancelPendingSelect,
}: Pick<ConversationListInput, 'onRename' | 'onDelete' | 'confirmDelete' | 't'> & {
  setEditingId: (id: string | null) => void;
  cancelPendingSelect: () => void;
}, { report }: ReportOption) {
  const commitRename = useCallback(
    (id: string, next: string) => {
      setEditingId(null);
      // No optimistic title update happens here — the row keeps rendering `item.title` from
      // props until the host's own state updates, so a rejection cannot leave the UI showing a
      // title the server didn't accept. Reporting the failure is what closes the remaining gap.
      if (onRename) void runChatHostEffect({ message: '[@jini-ai/chat] ConversationList onRename host effect failed:', effect: () => onRename(id, next) }, { report });
    },
    [onRename, report, setEditingId],
  );

  const startRename = (id: string) => {
    if (!onRename) return;
    cancelPendingSelect();
    setEditingId(id);
  };

  const requestDelete = useCallback(
    (item: ConversationListItem) => {
      if (!onDelete) return;
      const confirmer =
        confirmDelete ??
        // Only ever called from a click handler, so a browser `window` always exists here.
        ((c: ConversationListItem) =>
          window.confirm(t('Delete "{title}"? This cannot be undone.').replace('{title}', () => c.title ?? t('Untitled'))));
      // No optimistic removal — the row stays in `conversations` until the host's own state
      // drops it — so a rejected confirmer or `onDelete` cannot leave a deleted-looking row
      // behind; it only means the item silently never disappears. `onDelete` is the effect name
      // reported here since a rejecting confirmer is, from the host's perspective, also "the
      // delete didn't happen."
      void runChatHostEffect({ message: '[@jini-ai/chat] ConversationList onDelete host effect failed:', effect: async () => {
        if (await confirmer(item)) await onDelete(item.id);
      } }, { report });
    },
    [confirmDelete, onDelete, t, report],
  );

  return { commitRename, startRename, requestDelete };
}

function conversationCreationActions({
  onCreate, creationActions, setOpen,
}: { onCreate: ConversationListInput['onCreate']; creationActions: ConversationListInput['creationActions']; setOpen: (value: boolean) => void },
{ report }: ReportOption) {
  // No optimistic row is inserted — the list still comes straight from props — so a
  // rejection here cannot leave a phantom conversation on screen; it only means the
  // switcher closed without one actually being created. Reporting the failure closes
  // the remaining gap between "switcher closed" and "the host actually knows".
  const createConversation = () => {
    void runChatHostEffect({ message: '[@jini-ai/chat] ConversationList onCreate host effect failed:', effect: () => onCreate() }, { report });
    setOpen(false);
  };
  const createForKind = ({ kind }: { kind: NonNullable<ConversationListItem['kind']> }, _optional = {}) => {
    const action = creationActions?.[kind];
    // Never fall back to onCreate: that could write a site chat into desktop history or vice versa.
    if (!action || action.disabled) return;
    void runChatHostEffect({ message: `[@jini-ai/chat] ConversationList onCreate:${kind} host effect failed:`, effect: action.onCreate }, { report });
    setOpen(false);
  };
  return { createConversation, createForKind };
}

/** Manage search, selection timing, rename, deletion, and host effects for the switcher. */
export function useConversationListView(input: ConversationListInput, { report }: ReportOption = {}): {
  open: boolean; setOpen: React.Dispatch<React.SetStateAction<boolean>>;
  query: string; setQuery: React.Dispatch<React.SetStateAction<string>>;
  conversations: ConversationListItem[]; rawTitles: ReadonlyMap<string, string | null>;
  editingId: string | null; setEditingId: React.Dispatch<React.SetStateAction<string | null>>;
  rootRef: React.RefObject<HTMLDivElement | null>; visible: ConversationListItem[]; now: number;
  active: ConversationListItem | null; emptyLabel: () => React.ReactNode;
  scheduleSelect: (id: string) => void; selectionAnchor: React.RefObject<string | null>;
} & ReturnType<typeof useConversationListEdits> & ReturnType<typeof conversationCreationActions> {
  const { savedConversations, activeConversationId, onSelect, onCreate, creationActions, onDelete, onRename, onSearch, confirmDelete, emptyState, t } = input;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [savedServerResults, setServerResults] = useState<ConversationListItem[] | null>(null);
  const { conversations, serverResults, rawTitles } = useConversationListTitles({ conversations: savedConversations, serverResults: savedServerResults });
  const [editingId, setEditingId] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const deferredQuery = useDeferredValue(query);
  const { scheduleSelect, cancelPendingSelect } = useDelayedConversationSelection({ onSelect, setOpen });
  useCloseConversationList({ open, rootRef, setOpen });
  // A stale query is worse than no query: reopening to yesterday's filter looks like data loss.
  useEffect(() => {
    if (open) return;
    // Closing abandons a click still waiting to be distinguished from a double-click rename.
    cancelPendingSelect();
    setQuery('');
    setServerResults(null);
    setEditingId(null);
  }, [open, cancelPendingSelect]);

  const visible = useConversationResults({ onSearch, t, deferredQuery, conversations, serverResults, setServerResults }, { report });
  const selectionAnchor = useRef<string | null>(null);
  // One timestamp for the whole render so every row's "5m ago" is computed against the same
  // instant — otherwise rows drawn either side of a second boundary disagree.
  const now = Date.now();

  const { commitRename, startRename, requestDelete } = useConversationListEdits({
    onRename, onDelete, confirmDelete, t, setEditingId, cancelPendingSelect,
  }, { report });
  const active = conversations.find((c) => c.id === activeConversationId) ?? null;

  const emptyLabel = () => conversations.length === 0 ? emptyState ?? t('No conversations yet') : t('No conversations match');

  const { createConversation, createForKind } = conversationCreationActions({ onCreate, creationActions, setOpen }, { report });
  return { open, setOpen, query, setQuery, conversations, rawTitles, editingId, setEditingId, rootRef, visible, now, commitRename, startRename, requestDelete, active, emptyLabel, scheduleSelect, createConversation, createForKind, selectionAnchor };
}

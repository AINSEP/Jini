import type { Logger } from '@jini-ai/core/primitives';
/**
 * @module ConversationList
 *
 * The conversation switcher: new / select / delete / search / inline rename. Drop it
 * into `ChatPane`'s `leadingAccessory` slot — it needs no changes to `ChatPane` itself.
 *
 * Storage-agnostic by construction. It takes data and callbacks and owns nothing durable, so a
 * host backs it with `@jini-ai/chat/store/sqlite`'s `ChatHistoryStore`, an HTTP endpoint, or an in-memory
 * array without this file knowing the difference.
 *
 * Search is a **client-side filter by default**, and delegates to `onSearch` when a host provides
 * one. That default is not laziness: a host with no server search still gets a working filter,
 * and one whose list grows past a page swaps in a server query by passing a prop. The rule for
 * when to swap is concrete — a client filter over a *paginated* list silently searches only the
 * loaded page, so the moment a host paginates, it must provide `onSearch`.
 *
 * Rename has an explicit keyboard-accessible action as well as the legacy double-click shortcut.
 *
 * Unstyled semantic markup with `jini-conv-*` class names, matching every other component in this
 * package — a host supplies the CSS.
 */
import { useT } from '../hooks/context.js';
import { Icon } from './Icon.js';
import { useConversationListView } from './ConversationList.hooks.js';
import { conversationTriggerAttributes } from './ConversationList.rules.js';
import { ConversationTitleEditor } from './ConversationTitleEditor.js';
import { ConversationCreationButtons, ConversationKindIcon } from './ConversationList.creation.js';

/** The minimum a row needs to render. Mirrors `@jini-ai/chat/core`'s `ChatConversation`. */
export interface ConversationListItem {
  id: string;
  title: string | null;
  messageCount?: number;
  updatedAt?: number;
  pinned?: boolean;
  /** Host-owned transcript location; absence keeps older hosts' rows unclassified. */
  kind?: 'desktop' | 'site';
}

/** Opt in to explicit destinations. The host owns creation, selection and any site picker. */
export interface ConversationCreationActions {
  desktop: { onCreate: () => void | Promise<void>; disabled?: boolean };
  site: { onCreate: () => void | Promise<void>; disabled?: boolean };
}

export interface ConversationListProps {
  hooks: ConversationListHooks;
  selectable?: boolean;
  selectedIds?: readonly string[];
  onTogglePin?: (required: { id: string; pinned: boolean }) => void;
  onSelectionChange?: (required: { ids: string[] }) => void;
  report?: Pick<Logger, 'error'> | undefined;
  conversations: ConversationListItem[];
  activeConversationId: string | null;
  onSelect: (id: string) => void;
  onCreate: () => void | Promise<void>;
  /** Replaces the legacy New action with desktop/site actions; never inferred from tool scope. */
  creationActions?: ConversationCreationActions | undefined;
  /** Omit to hide deletion controls. */
  onDelete?: (id: string) => void | Promise<void>;
  /** Omit to hide renaming controls and its double-click shortcut. */
  onRename?: (id: string, title: string) => void | Promise<void>;
  /**
   * Server-backed search. Omit for the built-in client filter.
   *
   * **Required once the list is paginated** — see this module's header.
   */
  onSearch?: (query: string) => Promise<ConversationListItem[]>;
  /**
   * Confirm before deleting. Defaults to `window.confirm`; pass a custom dialog, or
   * `() => Promise.resolve(true)` to delete without asking.
   */
  confirmDelete?: (item: ConversationListItem) => boolean | Promise<boolean>;
  /** Disables the "New" action — e.g. while the current conversation is still empty. */
  createDisabled?: boolean;
  emptyState?: React.ReactNode;
  /** Replaces the trigger's accessible name (default "Conversations — {active title}"). */
  triggerLabel?: string;
  /**
   * `false` drops the trigger's native `title` tooltip, for a host that draws its own tooltip over
   * the icon (the browser's dark tip would otherwise show on top of it). Defaults to true.
   */
  nativeTitle?: boolean;
  /**
   * Shown at the foot of the open menu while `selectable` is on: the host's actions over the ticked
   * rows (e.g. "Delete selected"). They live beside the ticks they act on rather than in a header.
   */
  selectionActions?: React.ReactNode;
}

function relativeTime(updatedAt: number | undefined, now: number): string {
  if (updatedAt === undefined) return '';
  const seconds = Math.max(0, Math.round((now - updatedAt) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

/**
 * The row's pin toggle: an icon button like rename and delete, outline while unpinned and filled once
 * pinned. It was a bare text button ("Pin" / "Unpin"), which the admin's global button styles painted
 * as a full-size filled accent button on every row (owner, 2026-11-29). The visible tooltip is the
 * short verb; the accessible name keeps the chat's title so a screen reader knows which row it pins.
 */
function PinButton({ item, t, onTogglePin }: {
  item: ConversationListItem;
  t: (key: string) => string;
  onTogglePin: NonNullable<ConversationListProps['onTogglePin']>;
}) {
  const verb = t(item.pinned ? 'Unpin' : 'Pin');
  return <button
    type="button"
    className={item.pinned ? 'jini-conv-item-pin jini-conv-item-pin--pinned' : 'jini-conv-item-pin'}
    aria-label={`${verb} ${item.title ?? t('Untitled')}`}
    title={verb}
    data-testid={`conversation-pin-${item.id}`}
    onClick={() => onTogglePin({ id: item.id, pinned: !item.pinned })}
  >
    <Icon name="pin" size={12} fill={item.pinned ? 'currentColor' : 'none'} />
  </button>;
}

/** Only the host-supported actions are rendered; row selection remains independent. Icon-only, so
 *  each carries a hover tooltip naming what it does. */
function ConversationActions({ itemId, editing, canRename, canDelete, onRename, onDelete, t }: {
  itemId: string;
  editing: boolean;
  canRename: boolean;
  canDelete: boolean;
  onRename: () => void;
  onDelete: () => void;
  t: (key: string) => string;
}) {
  return <>
    {canRename && !editing ? <button
      type="button"
      className="jini-conv-item-rename"
      aria-label={t('Rename chat')}
      title={t('Rename chat')}
      data-testid={`conversation-rename-button-${itemId}`}
      onClick={onRename}
    >
      <Icon name="pencil" size={12} />
    </button> : null}
    {canDelete ? <button
      type="button"
      className="jini-conv-item-delete"
      aria-label={t('Delete conversation')}
      title={t('Delete conversation')}
      data-testid={`conversation-delete-${itemId}`}
      onClick={(event) => {
        event.stopPropagation();
        onDelete();
      }}
    >
      <Icon name="close" size={12} />
    </button> : null}
  </>;
}

/** Hooks ConversationList calls; the host passes the real ones or a test hands in fakes. */
export const defaultConversationListHooks = { useT, useConversationListView };
export type ConversationListHooks = typeof defaultConversationListHooks;

type ConversationListView = ReturnType<ConversationListHooks['useConversationListView']>;

/** The selection after a click on `itemId`: shift-click extends from the anchor, otherwise it toggles. */
function nextSelection({ selectedIds, visible, anchorId, itemId, shiftKey }: {
  selectedIds: readonly string[] | undefined;
  visible: readonly ConversationListItem[];
  anchorId: string | null;
  itemId: string;
  shiftKey: boolean;
}): Set<string> {
  const selected = new Set(selectedIds);
  const anchor = visible.findIndex(row => row.id === anchorId);
  const target = visible.findIndex(row => row.id === itemId);
  if (shiftKey && anchor !== -1) {
    for (const row of visible.slice(Math.min(anchor, target), Math.max(anchor, target) + 1)) selected.add(row.id);
  } else if (selected.has(itemId)) selected.delete(itemId);
  else selected.add(itemId);
  return selected;
}

function SelectCheckbox({ item, view, t, selectedIds, onSelectionChange }: {
  item: ConversationListItem;
  view: ConversationListView;
  t: (key: string) => string;
  selectedIds: readonly string[] | undefined;
  onSelectionChange: ConversationListProps['onSelectionChange'];
}) {
  const { visible, selectionAnchor } = view;
  return <button type="button" role="checkbox" className="jini-conv-item-check" aria-checked={selectedIds?.includes(item.id) ?? false}
    aria-label={`${t('Select')} ${item.title ?? t('Untitled')}`}
    onClick={event => {
      // Optimistic state belongs to the host, which also owns persistence and rejection handling.
      const selected = nextSelection({ selectedIds, visible, anchorId: selectionAnchor.current, itemId: item.id, shiftKey: event.shiftKey });
      selectionAnchor.current = item.id;
      onSelectionChange?.({ ids: [...selected] });
    }} />;
}

function ConversationItemBody({ item, view, t, onRename }: {
  item: ConversationListItem;
  view: ConversationListView;
  t: (key: string) => string;
  onRename: ConversationListProps['onRename'];
}) {
  const { rawTitles, editingId, setEditingId, commitRename, startRename, scheduleSelect, now } = view;
  if (onRename && editingId === item.id) {
    return (
      <ConversationTitleEditor
        title={rawTitles.get(item.id) ?? null}
        data-testid={`conversation-rename-${item.id}`}
        onCommit={(next) => commitRename(item.id, next)}
        onCancel={() => setEditingId(null)}
      />
    );
  }
  return (
    <button
      type="button"
      className="jini-conv-item-select"
      data-testid={`conversation-select-${item.id}`}
      title={onRename ? t('Double-click to rename') : undefined}
      onClick={() => scheduleSelect(item.id)}
      onDoubleClick={onRename ? () => startRename(item.id) : undefined}
    >
      <span className="jini-conv-item-title">{item.title ?? t('Untitled')}</span>
      <span className="jini-conv-item-meta">
        {item.messageCount === undefined ? '' : `${item.messageCount} msg · `}
        {relativeTime(item.updatedAt, now)}
      </span>
    </button>
  );
}

function ConversationRow({ item, view, t, activeConversationId, selectable, selectedIds, onSelectionChange, onTogglePin, onRename, onDelete }: {
  item: ConversationListItem;
  view: ConversationListView;
  t: (key: string) => string;
  activeConversationId: string | null;
  selectable: boolean | undefined;
  selectedIds: readonly string[] | undefined;
  onSelectionChange: ConversationListProps['onSelectionChange'];
  onTogglePin: ConversationListProps['onTogglePin'];
  onRename: ConversationListProps['onRename'];
  onDelete: ConversationListProps['onDelete'];
}) {
  const { editingId, startRename, requestDelete } = view;
  return (
    <div
      className={`jini-conv-item${item.id === activeConversationId ? ' jini-conv-item-active' : ''}`}
      data-testid={`conversation-item-${item.id}`}
    >
      {selectable ? <SelectCheckbox item={item} view={view} t={t} selectedIds={selectedIds} onSelectionChange={onSelectionChange} /> : null}
      <ConversationKindIcon kind={item.kind} t={t} />
      <ConversationItemBody item={item} view={view} t={t} onRename={onRename} />
      {/* After the title with rename and delete, so all row icons share one column. */}
      {onTogglePin ? <PinButton item={item} t={t} onTogglePin={onTogglePin} /> : null}
      <ConversationActions itemId={item.id} editing={editingId === item.id}
        canRename={Boolean(onRename)} canDelete={Boolean(onDelete)}
        onRename={() => startRename(item.id)} onDelete={() => requestDelete(item)} t={t} />
    </div>
  );
}

/** The open menu's heading with its count and creation actions, then the search field. */
function ConversationMenuHead({ view, t, createDisabled, creationActions }: {
  view: ConversationListView; t: (key: string) => string; createDisabled: boolean;
  creationActions: ConversationListProps['creationActions'];
}) {
  const { query, setQuery, conversations, createConversation, createForKind } = view;
  return <>
    <div className="jini-conv-head">
      <span className="jini-conv-heading">
        {t('Conversations')}
        {/* A separate element, not string concatenation: as one text node it rendered as
            "Conversations0" with nothing to space or style the number against. */}
        <span className="jini-conv-count" data-testid="conversation-count">
          {conversations.length}
        </span>
      </span>
      <ConversationCreationButtons actions={creationActions} disabled={createDisabled} t={t}
        onCreate={createConversation} onCreateKind={createForKind} />
    </div>

    <label className="jini-conv-search">
      <Icon name="search" size={13} />
      <input
        type="search"
        value={query}
        placeholder={t('Search conversations')}
        data-testid="conversation-search"
        onChange={(event) => setQuery(event.currentTarget.value)}
      />
    </label>
  </>;
}

/** The menu's scrolling rows (or its empty line), then the host's selection actions while ticking. */
function ConversationRows({ view, t, selectionActions, ...rowProps }: {
  view: ConversationListView;
  t: (key: string) => string;
  activeConversationId: string | null;
  selectable: boolean | undefined;
  selectedIds: readonly string[] | undefined;
  onSelectionChange: ConversationListProps['onSelectionChange'];
  onTogglePin: ConversationListProps['onTogglePin'];
  onRename: ConversationListProps['onRename'];
  onDelete: ConversationListProps['onDelete'];
  selectionActions: ConversationListProps['selectionActions'];
}) {
  const { visible, emptyLabel } = view;
  return <>
    <div className="jini-conv-list" data-testid="conversation-list">
      {/* Server search can find rows even when the host has no loaded conversations. */}
      {visible.length === 0 ? (
        <div className="jini-conv-empty">{emptyLabel()}</div>
      ) : (
        visible.map((item) => <ConversationRow key={item.id} item={item} view={view} t={t} {...rowProps} />)
      )}
    </div>
    {rowProps.selectable && selectionActions ? (
      <div className="jini-conv-selection-actions" data-testid="conversation-selection-actions">{selectionActions}</div>
    ) : null}
  </>;
}

export function ConversationList({
  conversations: savedConversations,
  activeConversationId,
  onSelect,
  onCreate,
  creationActions,
  onDelete,
  onRename,
  onSearch,
  confirmDelete,
  createDisabled = false,
  emptyState,
  triggerLabel,
  nativeTitle = true, hooks, report, selectable, selectedIds, onTogglePin, onSelectionChange, selectionActions,
}: ConversationListProps, _optional = {}) {
  const t = hooks.useT();
  const view = hooks.useConversationListView({ savedConversations, activeConversationId, onSelect, onCreate, creationActions, onDelete, onRename, onSearch, confirmDelete, emptyState, t }, { report });
  const { open, setOpen, active, rootRef } = view;

  return (
    <div className="jini-conv" ref={rootRef}>
      {/* Icon-only, and the label lives on the panel instead. An earlier version put the active
          conversation's title in the trigger AND a "Conversations" heading in the panel, which
          read as the same word twice and pushed the pane header out of alignment. */}
      <button
        type="button"
        className={`jini-conv-trigger${open ? ' jini-conv-trigger-open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        {...conversationTriggerAttributes({ activeTitle: active?.title, t }, { label: triggerLabel, nativeTitle })}
        data-testid="conversation-trigger"
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="comment" size={16} />
      </button>

      {open ? (
        <div className="jini-conv-menu" role="menu" data-testid="conversation-menu">
          <ConversationMenuHead view={view} t={t} createDisabled={createDisabled} creationActions={creationActions} />

          <ConversationRows view={view} t={t} activeConversationId={activeConversationId} selectable={selectable}
            selectedIds={selectedIds} onSelectionChange={onSelectionChange} onTogglePin={onTogglePin}
            onRename={onRename} onDelete={onDelete} selectionActions={selectionActions} />
        </div>
      ) : null}
    </div>
  );
}

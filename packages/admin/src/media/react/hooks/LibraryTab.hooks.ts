import { useInvalidate } from '../../../react/kit.js';
import { MEDIA_QUERY_KEYS, useMediaLibraryQuery } from './MediaQuery.hooks.js';
import { useEffect, useLayoutEffect, useRef, useState, useCallback } from 'react';
import type { RefObject } from 'react';
import type { TabViewProps } from '@jini-ai/core/contracts/admin-module';
import { useMediaController } from './MediaPorts.hooks.js';
import { createLibraryController } from '../../controllers/library.controller.js';
import { settleFromCache, useSharedMediaLibrary } from './MediaPage.hooks.js';
import { useMediaMessages, useMediaPorts } from './MediaPorts.hooks.js';
import type { MediaMessages } from '../../messages.en.js';
import { canReplaceMedia, canRestoreMedia, canTrashMedia } from '../../rules.js';
import type { MediaAsset, MediaContentTabId } from '../../models.js';
import type { LibraryState } from '../../controllers/library.controller.js';
import type { MediaApiPort } from '../../ports.js';
import { omitKeys } from '@jini-ai/core/records';
import { useContentRefreshSubscription } from '../../../shell/hooks/use-content-refresh-subscription.hooks.js';
type LibraryController = ReturnType<typeof createLibraryController>;
type Announce = (required: { message: string; focus: { id: string; index: number } }) => void;
const EMPTY_LABELS: Readonly<Record<MediaContentTabId, keyof MediaMessages>> = { images: 'emptyImages', videos: 'emptyVideos', all: 'empty' };
function contentFilter({ params }: { params: TabViewProps['params'] }, _optional: Record<string, never> = {}): MediaContentTabId {
  return params.filter === 'images' || params.filter === 'videos' ? params.filter : 'all';
}
function libraryPermissions({ permissions, api }: { permissions: readonly string[]; api: MediaApiPort }, _optional: Record<string, never> = {}) {
  return {
    canUpload: permissions.includes('media.upload'),
    canEdit: permissions.includes('media.update'),
    canTrash: permissions.includes('media.trash') && canTrashMedia({ api }),
    canReplace: permissions.includes('media.update') && canReplaceMedia({ api }),
    canRestore: permissions.includes('media.restore') && canRestoreMedia({ api }),
    canPurge: permissions.includes('media.delete.force'),
  };
}
/** Focuses the card with `id`, else whichever card now sits at `index`, else the grid itself. */
function focusCard({ grid, index }: { grid: HTMLDivElement | null; index: number }, { id }: { id?: string } = {}) {
  const cards = Array.from(grid?.querySelectorAll<HTMLElement>('[data-jini-part="media.card"]') ?? []);
  const byId = id === undefined ? undefined : cards.find(card => card.dataset.mediaId === id);
  const target = byId ?? cards[Math.min(index, cards.length - 1)] ?? grid;
  target?.focus({ preventScroll: true });
}
function queryView({ snapshot }: { snapshot: LibraryState | null }, _optional: Record<string, never> = {}) {
  return {
    statusFilter: snapshot?.query.status ?? 'all',
    orderBy: snapshot?.query.orderBy ?? 'created',
    search: snapshot?.query.search ?? '',
  };
}
function progressView({ snapshot, filter }: { snapshot: LibraryState | null; filter: MediaContentTabId }, _optional: Record<string, never> = {}) {
  return {
    loading: !snapshot || (snapshot.items === null && snapshot.loading && !snapshot.error),
    busy: snapshot?.busy ?? false,
    untyped: filter !== 'all' && snapshot?.hasUntyped === true,
  };
}
function purgeDialogView({ snapshot }: { snapshot: LibraryState | null }, _optional: Record<string, never> = {}) {
  const pending = snapshot?.pendingPurge;
  return { open: !!pending, pending: snapshot?.busy ?? false, ...(pending ? { filename: pending.title } : {}) };
}
function statusOptions({ api, t }: { api: MediaApiPort; t: MediaMessages }, _optional: Record<string, never> = {}) {
  const options = [{ value: 'all', label: t.allStatuses }, { value: 'active', label: t.active }, { value: 'trashed', label: t.trash }];
  return options.filter(option => option.value !== 'trashed' || canTrashMedia({ api }));
}
function queryHandlers({ controller }: { controller: LibraryController | null }, _optional: Record<string, never> = {}) {
  return {
    onStatus: ({ value }: { value: string }) => {
      const query = omitKeys({ source: controller?.getSnapshot().query ?? {}, keys: ['status'] });
      void controller?.setQuery({ query: { ...query, ...(value === 'active' || value === 'trashed' ? { status: value } : {}) } });
    },
    onSearch: ({ value: search }: { value: string }) => {
      void controller?.setQuery({ query: { ...controller.getSnapshot().query, search } });
    },
    onOrder: ({ value }: { value: string }) => {
      void controller?.setQuery({ query: { ...controller.getSnapshot().query, orderBy: value === 'alphabetical' ? 'alphabetical' : 'created' } });
    },
  };
}
function cardActions(
  { items, pendingIds, can, controller, announce, onEdit, onReplace, onPreview }: {
    items: readonly MediaAsset[]; pendingIds: readonly string[];
    can: ReturnType<typeof libraryPermissions>; controller: LibraryController | null; announce: Announce;
    onEdit: (item: MediaAsset) => void; onReplace: (item: MediaAsset) => void; onPreview: (index: number) => void;
  },
  _optional: Record<string, never> = {},
) {
  return items.map((item, index) => {
    const write = (run: Promise<boolean> | undefined, verb: string) => {
      void run?.then(saved => { if (saved) announce({ message: `${verb} ${item.title}`, focus: { id: item.id, index } }); });
    };
    return {
      item,
      busy: pendingIds.includes(item.id),
      ...(can.canEdit ? { onEdit: () => onEdit(item) } : {}),
      ...(can.canReplace && item.status !== 'trashed' ? { onReplace: () => onReplace(item) } : {}),
      onPreview: () => onPreview(index),
      ...(can.canTrash ? { onTrash: () => write(controller?.trash({ id: item.id }), 'Trashed') } : {}),
      ...(can.canRestore ? { onRestore: () => write(controller?.restore({ id: item.id }), 'Restored') } : {}),
      ...(can.canPurge ? { onPurge: () => controller?.requestPurge({ item }) } : {}),
    };
  });
}
/** Once a write has settled and the grid re-rendered, return focus to the affected card. */
function useFocusAfterWrites(
  { gridRef, snapshot }: { gridRef: RefObject<HTMLDivElement | null>; snapshot: LibraryState | null },
  _optional: Record<string, never> = {},
) {
  const [focusAfterAction, setFocusAfterAction] = useState<{ id: string; index: number } | null>(null);
  useLayoutEffect(() => {
    if (!focusAfterAction || snapshot?.busy || snapshot?.loading) return;
    focusCard({ grid: gridRef.current, index: focusAfterAction.index }, { id: focusAfterAction.id }); setFocusAfterAction(null);
  }, [focusAfterAction, snapshot?.busy, snapshot?.loading, snapshot?.items]);
  const [focusAfterPurge, setFocusAfterPurge] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (focusAfterPurge === null || snapshot?.pendingPurge || snapshot?.busy) return;
    focusCard({ grid: gridRef.current, index: focusAfterPurge }); setFocusAfterPurge(null);
  }, [focusAfterPurge, snapshot?.pendingPurge, snapshot?.busy, snapshot?.items]);
  return { setFocusAfterAction, setFocusAfterPurge };
}
/** Ports, the shared-or-local controller, cache settling and the reload-on-error recovery. */
function useLibraryController({ filter }: { filter: MediaContentTabId }, _optional: Record<string, never> = {}) {
  const { mediaApi, mediaEvents } = useMediaPorts();
  const shared = useSharedMediaLibrary();
  const cached = useMediaLibraryQuery({ api: mediaApi }, { enabled: !shared && !mediaApi.folders });
  const invalidate = useInvalidate();
  const local = useMediaController(
    {
      create: () => createLibraryController({ api: cached.api }, { query: { filter } }),
      dependencies: [cached.api, filter],
    },
    {
      start: ({ controller }) => {
        if (!shared) void controller.load();
      },
    },
  );
  const { controller, snapshot } = shared ?? local;
  const refresh = useCallback(() => {
    if (mediaApi.folders) void controller?.load();
    else invalidate({ key: MEDIA_QUERY_KEYS.root });
  }, [mediaApi, controller, invalidate]);
  useEffect(() => !shared ? mediaEvents?.subscribe({ onRefresh: refresh }) : undefined, [mediaEvents, shared, refresh]);
  // A shared controller is refreshed by the page that owns it.
  useContentRefreshSubscription({ resource: "media", onRefresh: useCallback(() => { if (!shared) refresh(); }, [shared, refresh]) }, { enabled: !mediaEvents });
  useEffect(() => { if (!shared) settleFromCache({ controller: local.controller, query: cached.query }); }, [shared, local.controller, cached.query.data, cached.query.error]);
  useEffect(() => {
    // A shared page controller survives tab unmounts. Re-entering after an error must
    // be a recovery opportunity even when its cached filter already matches this tab.
    if (controller?.getSnapshot().error && !controller.getSnapshot().loading) void controller.load();
  }, [controller]);
  return { mediaApi, controller, snapshot };
}
/** The asset open in the edit dialog and what happens when it saves. */
function useEditSession(
  { controller, items, setSuccess, setFocusAfterAction }: {
    controller: LibraryController | null; items: readonly MediaAsset[];
    setSuccess: (message: string) => void; setFocusAfterAction: (focus: { id: string; index: number }) => void;
  },
  _optional: Record<string, never> = {},
) {
  const [session, setSession] = useState<{ item: MediaAsset; startAtReplace: boolean } | null>(null);
  const editing = session?.item ?? null;
  function closeEdit() {
    setSession(null);
  }
  async function saved({ message }: { message?: string } = {}) {
    const item = editing;
    closeEdit();
    // Reread the authoritative version after replacement before announcing completion;
    // both card and lightbox obtain their versioned byte URL from the refreshed rows.
    await controller?.load();
    if (message) setSuccess(message);
    if (item) setFocusAfterAction({ id: item.id, index: Math.max(0, items.findIndex(row => row.id === item.id)) });
  }
  return {
    editing,
    startAtReplace: session?.startAtReplace ?? false,
    edit: (item: MediaAsset) => setSession({ item, startAtReplace: false }),
    replace: (item: MediaAsset) => setSession({ item, startAtReplace: true }),
    closeEdit,
    saved,
  };
}
/** With no trash the edit panel removes the asset itself, through the same confirm dialog. */
function editPanelDelete(
  { api, can, controller, item, closeEdit }: {
    api: MediaApiPort; can: ReturnType<typeof libraryPermissions>; controller: LibraryController | null;
    item: MediaAsset | null; closeEdit: () => void;
  },
  _optional: Record<string, never> = {},
) {
  if (!item || !can.canPurge || canTrashMedia({ api })) return {};
  return { onDeleteEditing: () => { closeEdit(); controller?.requestPurge({ item }); } };
}
/** Upload and purge writes of the library; announcements and focus return go through the passed setters. */
function libraryWrites(
  { controller, can, items, gridRef, setSuccess, setFocusAfterPurge }: {
    controller: LibraryController | null; can: ReturnType<typeof libraryPermissions>; items: readonly MediaAsset[];
    gridRef: RefObject<HTMLDivElement | null>; setSuccess: (message: string) => void; setFocusAfterPurge: (index: number) => void;
  },
  _optional: Record<string, never> = {},
) {
  return {
    async upload({ input, alt }: Parameters<LibraryController['upload']>[0]) {
      if (!can.canUpload) return false;
      const result = await controller?.upload({ input, ...(alt === undefined ? {} : { alt }) }) ?? false;
      if (result) gridRef.current?.focus({ preventScroll: true });
      return result;
    },
    cancelPurge: () => controller?.cancelPurge(),
    confirmPurge: () => {
      const item = controller?.getSnapshot().pendingPurge;
      // The controller refuses to purge without a pending item, so there is nothing to announce.
      if (!can.canPurge || !controller || !item) return undefined;
      const index = items.findIndex(row => row.id === item.id);
      return controller.confirmPurge({ confirmed: true }).then(saved => {
        if (saved) {
          setSuccess(`Deleted permanently ${item.title}`);
          setFocusAfterPurge(Math.max(0, index));
        }
      });
    },
  };
}
export function useLibraryTab(
  { params, permissions = [] }: TabViewProps,
  _optional: Record<string, never> = {},
) {
  const filter = contentFilter({ params });
  const t = useMediaMessages({});
  const { mediaApi, controller, snapshot } = useLibraryController({ filter });
  const gridRef = useRef<HTMLDivElement>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const { setFocusAfterAction, setFocusAfterPurge } = useFocusAfterWrites({ gridRef, snapshot });
  const items = snapshot?.items ?? [], pendingIds = snapshot?.pendingIds ?? [];
  const edit = useEditSession({ controller, items, setSuccess, setFocusAfterAction });
  // Lightbox — an index into the list, not the item itself, so arrow-key/navigation
  // buttons move the number without re-deriving "what's next" from an item reference.
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const can = libraryPermissions({ permissions, api: mediaApi });
  const announce: Announce = ({ message, focus }) => { setSuccess(message); setFocusAfterAction(focus); };
  const actions = cardActions({ items, pendingIds, can, controller, announce, onEdit: edit.edit, onReplace: edit.replace, onPreview: setLightboxIndex });
  return {
    emptyLabel: snapshot?.error ? '' : t[EMPTY_LABELS[filter]],
    canUpload: can.canUpload,
    success,
    gridRef,
    onRetry: () => { void controller?.load(); },
    canPurge: can.canPurge,
    controller,
    snapshot,
    actions,
    items,
    mediaApi,
    editing: edit.editing,
    startAtReplace: edit.startAtReplace,
    ...editPanelDelete({ api: mediaApi, can, controller, item: edit.editing, closeEdit: edit.closeEdit }),
    statusOptions: statusOptions({ api: mediaApi, t }),
    closeEdit: edit.closeEdit,
    saved: edit.saved,
    lightboxIndex,
    onNavigate: setLightboxIndex,
    closeLightbox: () => setLightboxIndex(null),
    ...queryHandlers({ controller }),
    ...queryView({ snapshot }),
    ...progressView({ snapshot, filter }),
    purgeDialog: purgeDialogView({ snapshot: mediaApi.reviewDelete ? null : snapshot }),
    ...libraryWrites({ controller, can, items, gridRef, setSuccess, setFocusAfterPurge }),
    t,
  };
}

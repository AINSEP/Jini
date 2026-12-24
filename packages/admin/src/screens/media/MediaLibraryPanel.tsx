import { useMediaSelection } from "./hooks/use-media-selection.hooks.js";
import type { AdminMedia } from "@jini-ai/core/contracts/site/cms-admin-media";
import type { MediaGridSize } from "./grid-size.js";
import type { MediaController } from "./hooks/use-media.hooks.js";
import type { MediaContentTabId } from "./hooks/use-media-tabs.hooks.js";
import type { MediaProps } from "./Media.js";
import { MediaDropZone } from "./MediaDropZone.js";
import { EditMediaModal } from "./MediaEditChildren.js";
import { MediaLightbox } from "./MediaLightbox.js";
import { MediaToolbar, MediaOrderControls } from "./MediaToolbar.js";
import { MediaPurgeDialog } from "./MediaPurgeDialog.js";
import { MediaGridOrEmpty, UploadConversionStatus, UntypedMediaNote } from "./MediaGridOrEmpty.js";

/**
 * Everything the "all"/"images"/"videos" tabs render — split out of `Media` for the same
 * "independent branches scored in their own scope" reasoning as `MediaToolbar`/`MediaPurgeDialog`/
 * `MediaGridOrEmpty` above: the error notice, edit-panel, and untyped-note ternaries were three
 * more of that component's own branches.
 *
 * Takes `Media`'s own controller spread rather than 20 individual props (`{...controller}` at the
 * call site below) — `media` is overridden with the already-null-checked value, since `Media` has
 * already handled the `!media` loading state by the time this renders.
 */
type MediaLibraryProps = Omit<MediaController, "media"> & {
  viewerTimeZone: string; activeTab: MediaContentTabId; visibleMedia: AdminMedia[]; mediaExpandHandles: string[];
} & Pick<MediaProps, "deps" | "kit" | "hooks">;
type MediaLibraryBodyProps = MediaLibraryProps & {
  gridSize: MediaGridSize; setGridSize: (value: MediaGridSize) => void;
};

export function MediaLibraryPanel(props: MediaLibraryProps, _optional = {}) {
  const [gridSize, setGridSize] = props.hooks.useMediaGridSizeHook({ storageKey: props.deps.MEDIA_GRID_SIZE_STORAGE_KEY });
  const gridProps = { ...props, gridSize, setGridSize };
  const { kit, deps, hooks, error, conversionNotice, editingItem, onMetadataSaved, setEditingId,
    activeTab, hasUntypedActive, hasMore, loadingMore, loadMoreError, loadMore, takeFiles, t } = props;
  const { MediaLoadMore } = kit;
  return (
    <MediaDropZone takeFiles={takeFiles} t={t}>
      {error ? <div className="notice error">{error}</div> : null}
      {/* Success belongs on the page because the upload dialog closes after a successful upload. */}
      <UploadConversionStatus deps={deps} notice={conversionNotice} t={t} />
      <MediaLibraryToolbar {...gridProps} />
      {/* EditMediaModal keys its form by asset id so changing assets reseeds the draft. */}
      <EditMediaModal useEditMediaPanelHook={hooks.useEditMediaPanelHook} useEditMediaModalHook={hooks.useEditMediaModalHook}
        useAdminKitValuesHook={hooks.useAdminKitValuesHook} item={editingItem} onSaved={onMetadataSaved}
        onCancel={() => setEditingId(null)} t={t} />
      {(activeTab === "images" || activeTab === "videos") && hasUntypedActive ? <UntypedMediaNote t={t} /> : null}
      <MediaLibraryGrid {...gridProps} />
      <MediaLoadMore hasMore={hasMore} loading={loadingMore} error={loadMoreError} onLoadMore={() => void loadMore()} t={t} />
      <MediaLibraryOverlays {...gridProps} />
    </MediaDropZone>
  );
}

function MediaLibraryToolbar(props: MediaLibraryBodyProps, _optional = {}) {
  const { kit, deps, hooks, orderBy, setOrderBy, gridSize, setGridSize, t } = props;
  const { Button, Dialog, TextField, DockHeaderTip, RemoteImageImport } = kit;
  const { defaultMediaImportPort, describeApiError } = deps;
  const { useRemoteImageImport, useFetchMutation } = hooks;
  const IMPORT_DIALOG_KIT = { Button, Dialog, TextField } satisfies Pick<MediaProps["kit"], "Button" | "Dialog" | "TextField">;
  return (
    <div className="toolbar media-order-row">
      <MediaOrderControls orderBy={orderBy} setOrderBy={setOrderBy} size={gridSize} setSize={setGridSize} t={t} />
      <div className="media-actions">
        <MediaToolbar {...props} />
        <RemoteImageImport useRemoteImageImportHook={useRemoteImageImport} t={t} kit={IMPORT_DIALOG_KIT} HeaderTip={DockHeaderTip}
          port={defaultMediaImportPort} describeError={describeApiError} useFetchMutation={useFetchMutation} />
      </div>
    </div>
  );
}

function MediaLibraryGrid({ useMediaSelectionHook = useMediaSelection, ...props }: MediaLibraryBodyProps & { useMediaSelectionHook?: typeof useMediaSelection }, _optional = {}) {
  const { kit, deps, hooks, activeTab, visibleMedia, mediaExpandHandles, gridSize, editingId, locale,
    viewerTimeZone, t, setLightboxIndex, toggleEditing, trash, restore, rowSavingId, setPendingPurge, retentionDays } = props;
  const selection = useMediaSelectionHook(props);
  const canSelect = activeTab !== "trash" && props.trashMany !== undefined;
  return (
    <>
      {canSelect && <MediaSelectionActions selection={selection} t={t} />}
      {activeTab === "trash" && retentionDays !== null ? <p className="page-description">{t("Items moved to Trash now are permanently deleted after {days} days. Items trashed earlier keep the date shown on their row.").replace("{days}", String(retentionDays))}</p> : null}
      <MediaGridOrEmpty kit={kit} deps={deps}
        useMediaCardDetailsHook={hooks.useMediaCardDetailsHook} useMediaPreviewHook={hooks.useMediaPreviewHook}
        useMediaCardMetadataHook={hooks.useMediaCardMetadataHook} activeTab={activeTab} visibleMedia={visibleMedia}
        mediaExpandHandles={mediaExpandHandles} gridSize={gridSize} editingId={editingId} locale={locale} viewerTimeZone={viewerTimeZone}
        t={t} onExpand={setLightboxIndex} onToggleEdit={toggleEditing} onTrash={trash} onRestore={restore}
        rowSavingId={rowSavingId} onRequestPurge={setPendingPurge} {...(canSelect ? { selection } : {})} />
    </>
  );
}

function MediaSelectionActions({ selection, t }: { selection: ReturnType<typeof useMediaSelection>; t: (key: string) => string }) {
  const count = selection.selected.size;
  return <>
    <div className="toolbar">
      <span role="status">{t("{count} selected").replace("{count}", String(count))}</span>
      <button className="btn-secondary" type="button" disabled={count === 0 || selection.pending} onClick={() => void selection.trashSelected()}>
        {t("Move to Trash")}
      </button>
    </div>
    {selection.failures.length > 0 && <ul className="notice error" role="alert">
      {selection.failures.map(({ item, reason }) => <li key={item.id}>{item.title} — {reason || t("delete failed")}</li>)}
    </ul>}
  </>;
}

function MediaLibraryOverlays(props: MediaLibraryBodyProps, _optional = {}) {
  const { kit, hooks, visibleMedia, lightboxIndex, setLightboxIndex, t, pendingPurge, rowSavingId, purge, setPendingPurge } = props;
  // The positional lightbox index must address the same ordered rows displayed by the grid.
  return (
    <>
      <MediaLightbox kit={kit} useMediaPreviewHook={hooks.useMediaPreviewHook} items={visibleMedia} activeIndex={lightboxIndex}
        onNavigate={setLightboxIndex} onClose={() => setLightboxIndex(null)} t={t} />
      <MediaPurgeDialog kit={kit} pendingPurge={pendingPurge} rowSavingId={rowSavingId} onConfirm={purge}
        onCancel={() => setPendingPurge(null)} t={t} />
    </>
  );
}

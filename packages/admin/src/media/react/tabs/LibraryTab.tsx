import { Button, Select, TextField } from '../../../react/kit.js';
import type { TabViewProps } from '@jini-ai/core/contracts/admin-module';
import { useLibraryTab } from '../hooks/LibraryTab.hooks.js';
import { MediaGrid } from '../components/MediaGrid.js';
import { UploadButton } from '../components/UploadButton.js';
import { EditMediaPanel } from '../components/EditMediaPanel.js';
import { useEditMediaPanel } from '../hooks/EditMediaPanel.hooks.js';
import { MediaLightbox } from '../components/MediaLightbox.js';
import { MediaPurgeDialog } from '../components/MediaPurgeDialog.js';
import { FolderBar } from '../components/FolderBar.js';

type LibraryView = ReturnType<typeof useLibraryTab>;
type LibraryMove = NonNullable<LibraryView['controller']>['moveItem'] | undefined;
function LibraryFolderBar({ vm, folders, move }: {
  vm: LibraryView; folders: NonNullable<LibraryView['mediaApi']>['folders']; move: LibraryMove;
}) {
  if (!folders) return null;
  return <FolderBar folderId={vm.snapshot?.query.folderId ?? null} listFolders={folders.listFolders} messages={vm.t}
    items={vm.items} onNavigate={({ folderId }) => {
      if (vm.controller) void vm.controller.setQuery({ query: { ...vm.controller.getSnapshot().query, folderId } });
    }} {...(move ? { onMove: move } : {})} />;
}

function LibraryResults({ vm, move }: { vm: LibraryView; move: LibraryMove }) {
  const gridOptions = move ? { folderDrag: true } : {};
  return <>
    {vm.untyped && <p className="jini-notice">{vm.t.untyped}</p>}
    {vm.snapshot?.error && <div className="jini-notice jini-notice-error"><p className="jini-notice-text" role="alert">{vm.snapshot.error}</p><Button onPress={vm.onRetry}>{vm.t.retry}</Button></div>}
    {vm.loading ? (
      <p className="jini-notice" role="status">{vm.t.loading}</p>
    ) : (
      <MediaGrid gridRef={vm.gridRef} emptyLabel={vm.emptyLabel} actions={vm.actions} api={vm.mediaApi} {...gridOptions} />
    )}
    {vm.snapshot?.nextCursor && <Button disabled={vm.loading} onPress={() => { void vm.controller?.loadMore(); }}>{vm.t.moreMedia}</Button>}
  </>;
}

export function LibraryTab({ useLibraryTabHook = useLibraryTab, ...props }: TabViewProps & { useLibraryTabHook?: typeof useLibraryTab }) {
  const vm = useLibraryTabHook(props);
  const folders = vm.mediaApi?.folders;
  const move = folders && props.permissions?.includes('media.update') ? vm.controller?.moveItem : undefined;
  return (
    <section className="jini-media-library" data-jini-part="media.library">
      <LibraryFolderBar vm={vm} folders={folders} move={move} />
      {vm.canUpload && <UploadButton upload={vm.upload} disabled={vm.busy} />}
      <div className="jini-media-order-control">
        <Select label={vm.t.orderBy} attrs={{ 'data-jini-part': 'media.sort', 'data-agent-element': 'media-order-by' }}
          value={vm.orderBy} onValueChange={vm.onOrder}
          options={[{ value: 'created', label: vm.t.orderCreated }, { value: 'alphabetical', label: vm.t.orderAlphabetical }]} />
      </div>
      {/* Keep the additional library controls agent-addressable without changing the legacy row. */}
      <div className="jini-media-library-filters" hidden>
        <TextField attrs={{ 'data-jini-part': 'media.search', 'data-agent-element': 'media-search' }} label={vm.t.searchMedia} value={vm.search} onValueChange={vm.onSearch} />
        <Select label={vm.t.status} value={vm.statusFilter} onValueChange={vm.onStatus} options={vm.statusOptions} />
      </div>
      <p className="jini-media-success" role="status" aria-live="polite" aria-atomic="true">{vm.success}</p>
      <LibraryResults vm={vm} move={move} />
      <MediaLightbox
        items={vm.items}
        api={vm.mediaApi}
        activeIndex={vm.lightboxIndex}
        onNavigate={vm.onNavigate}
        onClose={vm.closeLightbox}
      />
      {vm.editing && (
        <EditMediaPanel
          key={vm.editing.id}
          useEditMediaPanelHook={useEditMediaPanel}
          api={vm.mediaApi}
          item={vm.editing}
          onSaved={vm.saved}
          onClose={vm.closeEdit}
          startAtReplace={vm.startAtReplace}
          {...(vm.onDeleteEditing ? { onDelete: vm.onDeleteEditing } : {})}
        />
      )}
      <MediaPurgeDialog
        {...vm.purgeDialog}
        onCancel={vm.cancelPurge}
        onConfirm={vm.confirmPurge}
      />
    </section>
  );
}
export default LibraryTab;

import { useEffect, useState, type ReactNode } from 'react';
import type { MediaAsset } from '../../models.js';
import type { MediaFoldersPort } from '../../ports.js';
import { mediaMessagesEn, type MediaMessages } from '../../messages.en.js';

export const MEDIA_FOLDER_DRAG_TYPE = 'application/x-jini-media-id';
type Item = Pick<MediaAsset, 'id' | 'title' | 'version' | 'status'>;
type FolderPage = Awaited<ReturnType<MediaFoldersPort['listFolders']>>;
type FolderLink = { id: string | null; name: string };
const ROOT = 'root:';

function FolderPopover({ page, error, folderLink, onNext, messages }: {
  messages: MediaMessages;
  page: FolderPage | null; error: boolean; folderLink: (link: FolderLink) => ReactNode; onNext(value: string): void;
}) {
  return <details className="jini-media-folder-popover">
    <summary>{messages.folders}</summary>
    {page?.items.map(folderLink)}
    {page?.nextCursor && <button type="button" onClick={() => onNext(page.nextCursor!)}>{messages.moreFolders}</button>}
    {error && <p role="alert">{messages.foldersError}</p>}
  </details>;
}

export function FolderBar({ folderId, listFolders, items, onNavigate, onMove, messages = mediaMessagesEn }: {
  folderId: string | null;
  listFolders: MediaFoldersPort['listFolders'];
  items: readonly Item[];
  onNavigate(input: { folderId: string | null }): void;
  onMove?: (input: { item: Item; folderId: string | null }) => Promise<boolean>;
  messages?: MediaMessages;
}) {
  const [page, setPage] = useState<FolderPage | null>(null);
  const [error, setError] = useState(false);
  const [cursor, setCursor] = useState<{ parent: string | null; value: string } | null>(null);
  const [itemId, setItemId] = useState('');
  const [destination, setDestination] = useState('');
  const after = cursor?.parent === folderId ? cursor.value : undefined;
  useEffect(() => {
    const abort = new AbortController();
    setError(false);
    if (!after) { setPage(null); setDestination(''); }
    void listFolders({ parentId: folderId, ...(after !== undefined ? { cursor: after } : {}) }, { signal: abort.signal })
      .then(result => {
        if (!abort.signal.aborted) setPage(previous => ({ ...result, items: after ? [...(previous?.items ?? []), ...result.items] : result.items }));
      }, () => { if (!abort.signal.aborted) setError(true); });
    return () => abort.abort();
  }, [folderId, after, listFolders]);
  const available = items.filter(item => item.status === 'active');
  function move(id: string, target: string | null) {
    const item = available.find(row => row.id === id);
    if (item && target !== folderId) void onMove?.({ item, folderId: target });
  }
  function folderLink(link: FolderLink) {
    return <button type="button" key={link.id ?? ROOT} onClick={() => onNavigate({ folderId: link.id })}
      onDragOver={onMove ? event => { if (event.dataTransfer.types.includes(MEDIA_FOLDER_DRAG_TYPE)) event.preventDefault(); } : undefined}
      onDrop={onMove ? event => { event.preventDefault(); move(event.dataTransfer.getData(MEDIA_FOLDER_DRAG_TYPE), link.id); } : undefined}>
      {link.name}
    </button>;
  }
  return <div className="jini-media-folder-bar">
    <nav aria-label={messages.foldersNav}>{folderLink({ id: null, name: messages.library })}{page?.breadcrumb.map(folderLink)}</nav>
    <FolderPopover page={page} error={error} folderLink={folderLink} messages={messages} onNext={value => setCursor({ parent: folderId, value })} />
    {onMove && <form onSubmit={event => {
      event.preventDefault();
      if (destination) move(itemId, destination === ROOT ? null : destination.slice(3));
    }}>
      <label>{messages.itemToMove} <select value={itemId} onChange={event => setItemId(event.target.value)}>
        <option value="">{messages.chooseItem}</option>
        {available.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
      </select></label>
      <label>{messages.moveToFolder} <select value={destination} onChange={event => setDestination(event.target.value)}>
        <option value="">{messages.chooseFolder}</option>
        {folderId !== null && <option value={ROOT}>{messages.library}</option>}
        {page?.items.map(({ id, name }) => <option key={id} value={`id:${id}`}>{name}</option>)}
      </select></label>
      <button type="submit" disabled={!itemId || !destination}>{messages.move}</button>
    </form>}
  </div>;
}

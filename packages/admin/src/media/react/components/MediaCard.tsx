import { useRef } from 'react';
import { useOverflowTitle } from '../../../react/hooks/use-overflow-title.js';
import { Badge, Button, Menu } from '../../../react/kit.js';
import { useMediaCard } from '../hooks/MediaCard.hooks.js';
import type { MediaCardProps } from '../hooks/MediaCard.hooks.js';
import { EyeIcon, ExpandIcon, DocumentIcon } from './MediaIcons.js';
import { MEDIA_FOLDER_DRAG_TYPE } from './FolderBar.js';
/** Image (expandable when a preview exists), then video, then a download placeholder. */
function previewMedia(vm: ReturnType<typeof useMediaCard>) {
  if (vm.image) {
    const img = <img className="jini-media-card-media" src={vm.src} alt={vm.alt} loading="lazy" onError={vm.onImageError} />;
    return vm.imagePreview ? <Button className="jini-media-card-expand jini-media-card-expand-fill" variant="ghost" attrs={vm.previewAttrs} onPress={vm.preview}>
      {img}<ExpandIcon />
    </Button> : img;
  }
  if (vm.video) return <video className="jini-media-card-media" src={vm.src} controls preload="metadata" aria-label={vm.alt} onError={vm.onVideoError} />;
  return <div className="jini-media-card-placeholder"><DocumentIcon /><p className="jini-media-card-placeholder-text">Preview not available</p>{vm.src && <a className="jini-media-card-placeholder-link" href={vm.src} target="_blank" rel="noreferrer">Download original</a>}</div>;
}
function PreviewMarkup(vm: ReturnType<typeof useMediaCard>) {
  return <>
    {previewMedia(vm)}
    {vm.onEdit && <Button className="jini-media-card-edit" variant="ghost" attrs={vm.editAttrs} onPress={vm.onEdit} disabled={vm.busy}><EyeIcon /><span className="jini-visually-hidden">Edit metadata</span></Button>}
    {vm.canPreview && !vm.imagePreview && <Button className="jini-media-card-expand" variant="ghost" attrs={vm.previewAttrs} onPress={vm.preview}><ExpandIcon /><span className="jini-visually-hidden">View larger</span></Button>}
  </>;
}
/** The lightbox uses the same fallback chain without the grid's metadata and actions. */
export function MediaPreview({ useMediaCardHook = useMediaCard, ...props }: MediaCardProps & { useMediaCardHook?: typeof useMediaCard }) {
  const vm = useMediaCardHook(props);
  return <PreviewMarkup {...vm} />;
}
function MediaTitle({ title, useOverflowTitleHook = useOverflowTitle }: { title: string; useOverflowTitleHook?: typeof useOverflowTitle }) {
  const ref = useRef<HTMLHeadingElement>(null);
  const truncated = useOverflowTitleHook({ ref, deps: [title] });
  return <h3 ref={ref} className="jini-media-card-title" title={truncated ? title : undefined}>{title}</h3>;
}
function MediaDetails({ byteSize, metadataSeparator, uploadDate, item, useOverflowTitleHook = useOverflowTitle }: Pick<ReturnType<typeof useMediaCard>, 'byteSize' | 'metadataSeparator' | 'uploadDate' | 'item'> & {
  useOverflowTitleHook?: typeof useOverflowTitle;
}) {
  const ref = useRef<HTMLParagraphElement>(null);
  const truncated = useOverflowTitleHook({ ref, deps: [byteSize, metadataSeparator, uploadDate] });
  const title = [byteSize, metadataSeparator, uploadDate].join('');
  return <p ref={ref} className="jini-media-card-size" title={truncated ? title : undefined}>
    <span>{byteSize}</span>{metadataSeparator}{uploadDate && <time dateTime={item.createdAt}>{uploadDate}</time>}
  </p>;
}
export function MediaCard({ useMediaCardHook = useMediaCard, folderDrag, ...props }: MediaCardProps & { useMediaCardHook?: typeof useMediaCard; folderDrag?: boolean }) {
  const vm = useMediaCardHook(props);
  return <article className="jini-media-card" data-jini-part="media.card" data-media-id={vm.item.id} tabIndex={-1}
    draggable={folderDrag && vm.item.status === 'active' ? true : undefined}
    onDragStart={folderDrag && vm.item.status === 'active' ? event => {
      event.dataTransfer.setData(MEDIA_FOLDER_DRAG_TYPE, vm.item.id);
      event.dataTransfer.effectAllowed = 'move';
    } : undefined}>
    <div className="jini-media-card-preview" data-jini-part="media.preview.frame"><PreviewMarkup {...vm} /></div>
    <div className="jini-media-card-body">
      <MediaTitle title={vm.item.title} />
      <div className="jini-media-card-meta">
        {vm.item.status !== 'active' && <Badge className={vm.statusClassName} attrs={{ 'data-jini-part': 'media.status' }} tone={vm.statusTone}>{vm.statusLabel}</Badge>}
        {vm.menuItems.length > 0 && <Menu label={vm.menuLabel} attrs={vm.menuAttrs} items={vm.menuItems} disabled={vm.busy} />}
      </div>
      <MediaDetails byteSize={vm.byteSize} metadataSeparator={vm.metadataSeparator} uploadDate={vm.uploadDate} item={vm.item} />
      {vm.onChoose && <Button attrs={{ 'data-jini-part': 'media.choose', 'aria-label': vm.chooseLabel, 'data-agent-element': `media-choose-${vm.item.id}` }} onPress={vm.onChoose}>Choose</Button>}
    </div>
  </article>;
}

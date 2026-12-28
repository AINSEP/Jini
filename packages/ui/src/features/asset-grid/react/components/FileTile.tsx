import { useId } from 'react';
import type { DataAttributes } from '../../../../utils/data-attributes.js';
import { RemixIcon } from '../../../../react/components/RemixIcon.js';
import { fileGlyphs, fileTileKind } from '../../../file-tree/file-glyphs.js';
import { fileTileMessages } from '../../../i18n/dictionaries/shared-ui.js';
import { useT } from '../../../i18n/index.js';
import { useTilePreview } from './FileTile.hooks.js';

export type FileTileIconProps =
  | { kind: 'folder' }
  | { kind: 'file'; name: string };

/** Decorative thumbnail for a tile or an AssetGrid card that has no preview image. */
export function FileTileIcon(props: FileTileIconProps) {
  const type = props.kind === 'folder' ? 'folder' : fileTileKind(props.name);
  return <span className="jini-file-tile-icon" data-file-type={type} aria-hidden="true">
    <RemixIcon name={type === 'folder' ? 'folder-fill' : fileGlyphs[type]} size={32} />
  </span>;
}

export interface FileTileProps {
  name: string;
  onOpen: () => void;
  description?: string;
  disabled?: boolean;
  useTHook?: typeof useT;
  /** The button's tooltip; the name by default. */
  title?: string;
  /** `data-*` attributes for the button. */
  dataAttributes?: DataAttributes;
  /** `FileTile` only: a decorative picture shown in place of the file icon, unless it fails to load. */
  previewSrc?: string | null | undefined;
  useTilePreviewHook?: typeof useTilePreview;
}

export type FolderTileProps = Omit<FileTileProps, 'previewSrc' | 'useTilePreviewHook'>;

function Tile({ kind, name, onOpen, description, disabled, useTHook = useT, title, dataAttributes, previewSrc,
  useTilePreviewHook = useTilePreview }: FileTileProps & { kind: 'file' | 'folder' }) {
  const preview = useTilePreviewHook(kind === 'file' ? previewSrc : null);
  const t = useTHook();
  const descriptionId = useId();
  const label = t(kind === 'folder' ? fileTileMessages.openFolder : fileTileMessages.openFile, { name });
  return <button {...dataAttributes} type="button" className="jini-file-tile" disabled={disabled} aria-label={label}
    aria-describedby={description ? descriptionId : undefined} onClick={onOpen} title={title ?? name}>
    {preview.src
      ? <img className="jini-file-tile__preview" src={preview.src} alt="" loading="lazy" decoding="async" onError={preview.onError} />
      : <FileTileIcon kind={kind} name={name} />}
    <span className="jini-file-tile__name">{name}</span>
    {description && <span id={descriptionId} className="jini-file-tile__description">{description}</span>}
  </button>;
}

export function FileTile(props: FileTileProps) {
  return <Tile kind="file" {...props} />;
}

export function FolderTile(props: FolderTileProps) {
  return <Tile kind="folder" {...props} />;
}

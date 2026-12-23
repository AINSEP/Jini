import { useState, type ReactElement, useImperativeHandle, type Ref } from 'react';
import { useGlobalKeydown } from '../../../../browser/useGlobalKeydown.js';
import { useT } from '../../../i18n/index.js';
import { useFileDropzone } from '../hooks/useFileDropzone.js';
import { useFileDropzonePreviews } from '../hooks/useFileDropzonePreviews.js';
import { FileDropzoneThumbnailGrid } from './FileDropzoneThumbnailGrid.js';
import { FileDropzoneLightbox } from './FileDropzoneLightbox.js';
import { FileDropzoneNameList } from './FileDropzoneNameList.js';
import { FileDropzoneZone } from './FileDropzoneZone.js';
import type { FileDropzonePreviewState } from '../../types.js';

export interface FileDropzoneSecondaryAction {
  label: string;
  onClick: () => void;
}

// Stable identity for the "no files" case — `files ?? []` would otherwise
// allocate a fresh array every render, and `useFileDropzonePreviews` keys its
// effects on `files` by reference: a fresh array every render re-triggers
// those effects, whose own `setState` calls (a new, also-fresh `Map` each
// time) re-render this component, recreating the fallback array again — an
// infinite render loop whenever `files` is omitted entirely.
const NO_FILES: File[] = [];

export interface FileDropzoneProps {
  /** Heading above the zone (e.g. `"Local code"`). Omit for a bare zone with no heading. */
  label?: string;
  /** Prompt shown inside the zone. Defaults to a generic drag/drop/browse prompt (varying on `enablePaste`). */
  prompt?: string;
  /** Helper text under the zone. */
  helper?: string;
  /** Native file input `accept` attribute. */
  accept?: string;
  /** Enables directory selection (`webkitdirectory`) on the native input, and folder-aware drag/drop (folders are always expanded on drop regardless of this flag — it only controls whether the native file-picker itself offers folder selection). */
  directory?: boolean;
  /** Enables a page-wide clipboard-paste listener that stages pasted files directly. */
  enablePaste?: boolean;
  /** Disables file intake through drop, paste, and browsing. Takes precedence over `passive`. */
  disabled?: boolean;
  /** Keeps the drop target active while disabling browsing, including keyboard activation. */
  passive?: boolean;

  /** Staged files for the kind-aware thumbnail-grid + lightbox variant. */
  files?: File[];
  /** Remove one staged file (thumbnail-grid variant). Omit to render the grid without remove tiles. */
  onRemove?: (file: File) => void;

  /** Staged names for the simple labeled variant (no `File` objects retained). */
  names?: string[];
  /** Remove one staged name (simple variant). Names render as plain zone text instead of a removable chip list when this is omitted. */
  onRemoveName?: (name: string) => void;

  /** Resolved files ready to stage — always the fully directory-expanded flat list, regardless of drag/click/paste origin. */
  onFiles: (files: File[]) => void;
  /** Fires on a native click on the zone. Drag/drop and paste don't trigger it. */
  onZoneClick?: () => void;
  /** Surfaces a read error (e.g. a dropped folder failed to enumerate), or clears it (`null`). */
  onError?: (message: string | null) => void;
  /** Wraps staging of a large selection so a host can show a loading affordance while it resolves — see `react/hooks/useFileDropzone.ts`. */
  onProcessingStart?: () => () => void;

  /** External browse-folder trigger (e.g. a desktop-host native folder picker), rendered as a button beside the zone. */
  onBrowseFolder?: () => void;
  /** Receives a handle that opens the file dialog, for a button the host draws elsewhere. */
  pickerRef?: Ref<FileDropzonePicker> | undefined;
  /** A host-injected secondary affordance rendered below the zone (e.g. "Select from library"). Renders only when supplied — replaces the origin's product-specific feature-flag gate with plain prop presence. */
  secondaryAction?: FileDropzoneSecondaryAction;
  /** Custom hook overrides for dependency injection / testing. */
  useFileDropzoneViewModelHook?: typeof useFileDropzoneViewModel;
  useFileDropzone?: typeof useFileDropzone;
  useFileDropzonePreviews?: typeof useFileDropzonePreviews;
  /** The other hooks the dropzone calls; defaults to the real ones, a test hands in fakes. */
  hooks?: FileDropzoneHooks | undefined;
}

/** Lets a host control outside the zone open the file dialog. */
export interface FileDropzonePicker {
  /** Does nothing while the zone is disabled or passive. Call it from a user gesture. */
  open: () => void;
}

export const defaultFileDropzoneHooks = { useT, useGlobalKeydown };
type FileDropzoneHooks = typeof defaultFileDropzoneHooks;

/** The heading above the zone; a bare zone has none. */
function FileDropzoneLabel({ label, t }: { label: string | undefined; t: (key: string) => string }) {
  return label ? <strong className="jini-file-dropzone__label">{t(label)}</strong> : null;
}

/** The external browse-folder trigger a desktop host supplies, beside the zone. */
function FileDropzoneBrowseFolder({ onBrowseFolder, browseDisabled, t }: { browseDisabled: boolean; onBrowseFolder: (() => void) | undefined; t: (key: string) => string }) {
  if (!onBrowseFolder) return null;
  return (
    <button type="button" className="jini-file-dropzone__browse-folder" disabled={browseDisabled} onClick={onBrowseFolder}>
      {t('Browse folder')}
    </button>
  );
}

/**
 * Consolidates two independent OD file-staging zones into one
 * primitive: `DesignSystemAssetDropzone.tsx` (a rich, kind-aware thumbnail
 * grid with click-to-enlarge preview over staged `File[]`) and
 * `DesignSystemFlow.tsx`'s `DropZone` (a labeled, prompt-driven zone with a
 * file-dialog cancel-vs-still-loading detection heuristic and a plain
 * staged-names list). Both are the same underlying interaction — native
 * drag/drop + click-to-browse resolving to a flat `File[]` — configured
 * differently; see `070311a07^:packages/ui/source-map.md` (section "features/file-dropzone/") for the full writeup.
 */
function useFileDropzoneViewModel(props: FileDropzoneProps) {
  const hooks = props.hooks ?? defaultFileDropzoneHooks;
  const t = hooks.useT();
  const [lightboxFile, setLightboxFile] = useState<File | null>(null);
  const useDropzone = props.useFileDropzone ?? useFileDropzone;
  const usePreviews = props.useFileDropzonePreviews ?? useFileDropzonePreviews;
  const { onFiles, onZoneClick, onError, onProcessingStart, enablePaste = false, disabled = false, passive = false } = props;
  const dropzone = useDropzone({ onFiles, onZoneClick, onError, onProcessingStart, enablePaste, disabled });
  useFileDropzonePickerHandle({ pickerRef: props.pickerRef, openPicker: dropzone.openPicker, blocked: disabled || passive });
  const previews = usePreviews(props.files ?? NO_FILES);
  hooks.useGlobalKeydown({
    handler: (event) => { if (event.key === 'Escape') setLightboxFile(null); },
  }, { enabled: lightboxFile !== null });
  return { t, dropzone, previews, lightboxFile, setLightboxFile };
}

function useFileDropzonePickerHandle({ pickerRef, openPicker, blocked }: {
  pickerRef: Ref<FileDropzonePicker> | undefined; openPicker: () => void; blocked: boolean;
}) {
  useImperativeHandle(pickerRef, () => ({ open: () => { if (!blocked) openPicker(); } }), [openPicker, blocked]);
}

export function FileDropzone({ useFileDropzoneViewModelHook = useFileDropzoneViewModel, ...props }: FileDropzoneProps): ReactElement {
  const { t, dropzone, previews, lightboxFile, setLightboxFile } = useFileDropzoneViewModelHook(props);
  const { label, prompt, helper, accept, directory, enablePaste = false, disabled = false, passive = false, names, onRemoveName, onBrowseFolder } = props;
  const canPaste = enablePaste && !disabled;
  const isSimpleVariant = names !== undefined;
  // The helper renders inside the zone for thumbnails, below staged names for the simple variant.
  const helperText = helper ? t(helper) : undefined;
  return (
    <div className="jini-file-dropzone">
      <FileDropzoneLabel label={label} t={t} />
      <div className="jini-file-dropzone__wrap">
        <FileDropzoneZone
          dropzone={dropzone}
          zoneText={resolveZoneText({ t, names, canPaste, disabled, passive }, { prompt, onRemoveName })}
          accept={accept}
          directory={directory}
          enablePaste={canPaste}
          disabled={disabled}
          passive={passive}
          hint={isSimpleVariant ? undefined : helperText}
        />
        <FileDropzoneBrowseFolder onBrowseFolder={onBrowseFolder} browseDisabled={disabled || passive} t={t} />
      </div>
      <FileDropzoneStaged
        {...props}
        previews={previews}
        lightboxFile={lightboxFile}
        setLightboxFile={setLightboxFile}
        simpleHelper={isSimpleVariant ? helperText : undefined}
      />
    </div>
  );
}

/**
 * The zone's inner text: the staged names themselves for the simple variant
 * when they can't be removed individually (no `onRemoveName` → no chip list),
 * otherwise the host prompt or a default drag/drop(/paste)/browse prompt.
 */
function resolveZoneText(
  { t, canPaste, names, disabled, passive }: { t: (key: string) => string; canPaste: boolean; names: string[] | undefined; disabled: boolean; passive: boolean },
  { prompt, onRemoveName }: { prompt?: string | undefined; onRemoveName?: ((name: string) => void) | undefined },
): string {
  if (names && names.length > 0 && !onRemoveName) return names.join(', ');
  if (prompt) return t(prompt);
  if (disabled) return t('File uploads disabled');
  if (passive) return canPaste ? t('Drag & drop or paste') : t('Drag & drop');
  return canPaste ? t('Drag & drop, paste, or browse') : t('Drag & drop or browse');
}

interface FileDropzoneStagedProps {
  previews: FileDropzonePreviewState;
  lightboxFile: File | null;
  setLightboxFile: (file: File | null) => void;
  secondaryAction?: FileDropzoneSecondaryAction | undefined;
  label?: string | undefined;
  names?: string[] | undefined;
  onRemoveName?: ((name: string) => void) | undefined;
  files?: File[] | undefined;
  onRemove?: ((file: File) => void) | undefined;
  /** Already-translated helper paragraph for the simple variant. */
  simpleHelper?: string | undefined;
  useTHook?: typeof useT;
}

/** Everything below the zone: the secondary action, the staged names/thumbnails, the simple-variant helper, and the lightbox. Empty `names`/`files` render nothing — `FileDropzoneNameList` and `FileDropzoneThumbnailGrid` both return `null` for an empty list. */
function FileDropzoneStaged({
  previews,
  lightboxFile,
  setLightboxFile,
  secondaryAction,
  label,
  names,
  onRemoveName,
  files,
  onRemove,
  simpleHelper,
  useTHook = useT,
}: FileDropzoneStagedProps) {
  const t = useTHook();
  return (
    <>
      {secondaryAction ? (
        <div className="jini-file-dropzone__secondary">
          <button type="button" className="jini-file-dropzone__secondary-action" onClick={secondaryAction.onClick}>
            {t(secondaryAction.label)}
          </button>
        </div>
      ) : null}

      {names && onRemoveName ? (
        <FileDropzoneNameList
          names={names}
          onRemoveName={onRemoveName}
          ariaLabel={label ? t('{label} selections', { label: t(label) }) : t('Selections')}
        />
      ) : null}

      {files ? (
        <FileDropzoneThumbnailGrid files={files} previews={previews} onSelect={setLightboxFile} onRemove={onRemove} />
      ) : null}

      {simpleHelper ? <p className="jini-file-dropzone__helper">{simpleHelper}</p> : null}

      {lightboxFile ? (
        <FileDropzoneLightbox file={lightboxFile} previews={previews} onClose={() => setLightboxFile(null)} />
      ) : null}
    </>
  );
}

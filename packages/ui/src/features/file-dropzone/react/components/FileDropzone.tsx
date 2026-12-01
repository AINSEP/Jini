import { useT } from '../../../i18n/index.js';
import { useFileDropzone } from '../hooks/useFileDropzone.js';
import { FileDropzoneNameList } from './FileDropzoneNameList.js';
import { FileDropzoneZone } from './FileDropzoneZone.js';

export interface FileDropzoneSecondaryAction {
  label: string;
  onClick: () => void;
}

export interface FileDropzoneProps {
  /** Heading above the zone (e.g. `"Local code"`). Omit for a bare zone with no heading. */
  label?: string;
  /** Prompt shown inside the zone. Defaults to a generic drag/drop/browse prompt. */
  prompt?: string;
  /** Helper text under the zone. */
  helper?: string;
  /** Native file input `accept` attribute. */
  accept?: string;
  /** Staged names for the simple labeled variant (no `File` objects retained). */
  names?: string[];
  /** Remove one staged name (simple variant). Names render as plain zone text instead of a removable chip list when this is omitted. */
  onRemoveName?: (name: string) => void;

  /** Resolved files ready to stage — always the fully directory-expanded flat list, regardless of drag/click origin. */
  onFiles: (files: File[]) => void;
  /** External browse-folder trigger (e.g. a desktop-host native folder picker), rendered as a button beside the zone. */
  onBrowseFolder?: () => void;
  /** A host-injected secondary affordance rendered below the zone (e.g. "Select from library"). Renders only when supplied — replaces the origin's product-specific feature-flag gate with plain prop presence. */
  secondaryAction?: FileDropzoneSecondaryAction;
  /** Custom hook overrides for dependency injection / testing. */
  useFileDropzone?: typeof useFileDropzone;
  /** The other hooks the dropzone calls; defaults to the real ones, a test hands in fakes. */
  hooks?: FileDropzoneHooks | undefined;
}

export const defaultFileDropzoneHooks = { useT };
export type FileDropzoneHooks = typeof defaultFileDropzoneHooks;

/** The heading above the zone; a bare zone has none. */
function FileDropzoneLabel({ label, t }: { label: string | undefined; t: (key: string) => string }) {
  return label ? <strong className="jini-file-dropzone__label">{t(label)}</strong> : null;
}

/** The external browse-folder trigger a desktop host supplies, beside the zone. */
function FileDropzoneBrowseFolder({ onBrowseFolder, t }: { onBrowseFolder: (() => void) | undefined; t: (key: string) => string }) {
  if (!onBrowseFolder) return null;
  return (
    <button type="button" className="jini-file-dropzone__browse-folder" onClick={onBrowseFolder}>
      {t('Browse folder')}
    </button>
  );
}

/** Native file staging with optional host copy and staged names. */
export function FileDropzone({
  label,
  prompt,
  helper,
  accept,
  names,
  onRemoveName,
  onFiles,
  onBrowseFolder,
  secondaryAction,
  useFileDropzone: useFileDropzoneHook = useFileDropzone,
  hooks = defaultFileDropzoneHooks,
}: FileDropzoneProps) {
  const t = hooks.useT();
  const dropzone = useFileDropzoneHook({ onFiles });

  const isSimpleVariant = names !== undefined;
  // The helper renders inside the bare zone, and as a
  // paragraph under the staged names for the simple (`names`) variant.
  const helperText = helper ? t(helper) : undefined;

  return (
    <div className="jini-file-dropzone">
      <FileDropzoneLabel label={label} t={t} />
      <div className="jini-file-dropzone__wrap">
        <FileDropzoneZone
          dropzone={dropzone}
          zoneText={resolveZoneText({ t, names }, { prompt, onRemoveName })}
          accept={accept}
          hint={isSimpleVariant ? undefined : helperText}
        />
        <FileDropzoneBrowseFolder onBrowseFolder={onBrowseFolder} t={t} />
      </div>

      <FileDropzoneStaged
        secondaryAction={secondaryAction}
        label={label}
        names={names}
        onRemoveName={onRemoveName}
        simpleHelper={isSimpleVariant ? helperText : undefined}
      />
    </div>
  );
}

/**
 * The zone's inner text: the staged names themselves for the simple variant
 * when they can't be removed individually (no `onRemoveName` → no chip list),
 * otherwise the host prompt or a default drag/drop/browse prompt.
 */
function resolveZoneText(
  { t, names }: { t: (key: string) => string; names: string[] | undefined },
  { prompt, onRemoveName }: { prompt?: string | undefined; onRemoveName?: ((name: string) => void) | undefined },
): string {
  if (names && names.length > 0 && !onRemoveName) return names.join(', ');
  if (prompt) return t(prompt);
  return t('Drag & drop or browse');
}

interface FileDropzoneStagedProps {
  secondaryAction?: FileDropzoneSecondaryAction | undefined;
  label?: string | undefined;
  names?: string[] | undefined;
  onRemoveName?: ((name: string) => void) | undefined;
  /** Already-translated helper paragraph for the simple variant. */
  simpleHelper?: string | undefined;
  useTHook?: typeof useT;
}

/** Secondary action, staged names and helper copy below the zone. */
function FileDropzoneStaged({
  secondaryAction,
  label,
  names,
  onRemoveName,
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

      {simpleHelper ? <p className="jini-file-dropzone__helper">{simpleHelper}</p> : null}
    </>
  );
}

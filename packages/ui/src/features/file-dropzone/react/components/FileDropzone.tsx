import { useEffect, useState } from 'react';
import { useFileDropzonePreviews } from '../hooks/useFileDropzonePreviews.js';
import { FileDropzoneThumbnailGrid } from './FileDropzoneThumbnailGrid.js';
import { FileDropzoneLightbox } from './FileDropzoneLightbox.js';
import { FileDropzoneNameList } from './FileDropzoneNameList.js';
import { useT } from '../../../i18n/index.js';
import { useFileDropzone } from '../hooks/useFileDropzone.js';
import { FileDropzoneZone } from './FileDropzoneZone.js';

export interface FileDropzoneProps {
  files?: File[];
  onRemove?: (file: File) => void;
  names?: string[];
  onRemoveName?: (name: string) => void;
  useFileDropzonePreviews?: typeof useFileDropzonePreviews;
  /** Optional heading above the zone. */
  label?: string;
  /** Prompt and helper are translation keys. */
  prompt?: string;
  helper?: string;
  accept?: string;
  onFiles: (files: File[]) => void;
  useFileDropzone?: typeof useFileDropzone;
  hooks?: FileDropzoneHooks | undefined;
}

export const defaultFileDropzoneHooks = { useT };
type FileDropzoneHooks = typeof defaultFileDropzoneHooks;

export function FileDropzone({
  label, prompt, helper, accept, onFiles, files, onRemove, names, onRemoveName,
  useFileDropzonePreviews: usePreviews = useFileDropzonePreviews,
  useFileDropzone: useFileDropzoneHook = useFileDropzone,
  hooks = defaultFileDropzoneHooks,
}: FileDropzoneProps) {
  const t = hooks.useT();
  const previews = usePreviews(files ?? EMPTY_FILES);
  const [selected, setSelected] = useState<File | null>(null);
  useEffect(() => {
    if (selected === null) return;
    const dismiss = (event: KeyboardEvent) => { if (event.key === 'Escape') setSelected(null); };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [selected]);
  const dropzone = useFileDropzoneHook({ onFiles });
  const zoneText = prompt ? t(prompt) : t('Drag & drop or browse');
  return (
    <div className="jini-file-dropzone">
      {label ? <strong className="jini-file-dropzone__label">{t(label)}</strong> : null}
      <div className="jini-file-dropzone__wrap">
        <FileDropzoneZone
          dropzone={dropzone}
          zoneText={zoneText}
          accept={accept}
          hint={helper ? t(helper) : undefined}
        />
      </div>
      {names && onRemoveName ? <FileDropzoneNameList names={names} onRemoveName={onRemoveName} ariaLabel={t('Selections')} /> : null}
      {files ? <FileDropzoneThumbnailGrid files={files} previews={previews} onSelect={setSelected} onRemove={onRemove} /> : null}
      {selected ? <FileDropzoneLightbox file={selected} previews={previews} onClose={() => setSelected(null)} /> : null}
    </div>
  );
}

const EMPTY_FILES: File[] = [];

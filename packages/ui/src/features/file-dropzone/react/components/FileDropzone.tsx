import { useT } from '../../../i18n/index.js';
import { useFileDropzone } from '../hooks/useFileDropzone.js';
import { FileDropzoneZone } from './FileDropzoneZone.js';

export interface FileDropzoneProps {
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
  label, prompt, helper, accept, onFiles,
  useFileDropzone: useFileDropzoneHook = useFileDropzone,
  hooks = defaultFileDropzoneHooks,
}: FileDropzoneProps) {
  const t = hooks.useT();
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
    </div>
  );
}

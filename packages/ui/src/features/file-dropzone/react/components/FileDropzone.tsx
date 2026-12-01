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
  /** Native folder selection; dropped folders are always expanded independently. */
  directory?: boolean;
  enablePaste?: boolean;
  onFiles: (files: File[]) => void;
  onZoneClick?: () => void;
  onError?: (message: string | null) => void;
  useFileDropzone?: typeof useFileDropzone;
  hooks?: FileDropzoneHooks | undefined;
}

export const defaultFileDropzoneHooks = { useT };
type FileDropzoneHooks = typeof defaultFileDropzoneHooks;

export function FileDropzone({
  label, prompt, helper, accept, directory, enablePaste = false,
  onFiles, onZoneClick, onError,
  useFileDropzone: useFileDropzoneHook = useFileDropzone,
  hooks = defaultFileDropzoneHooks,
}: FileDropzoneProps) {
  const t = hooks.useT();
  const dropzone = useFileDropzoneHook({ onFiles, onZoneClick, onError, enablePaste });
  const zoneText = prompt ? t(prompt) : t(enablePaste ? 'Drag & drop, paste, or browse' : 'Drag & drop or browse');
  return (
    <div className="jini-file-dropzone">
      {label ? <strong className="jini-file-dropzone__label">{t(label)}</strong> : null}
      <div className="jini-file-dropzone__wrap">
        <FileDropzoneZone
          dropzone={dropzone}
          zoneText={zoneText}
          accept={accept}
          directory={directory}
          enablePaste={enablePaste}
          hint={helper ? t(helper) : undefined}
        />
      </div>
    </div>
  );
}

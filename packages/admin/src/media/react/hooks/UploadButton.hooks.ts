import { mediaFolderDrop } from '../../folder-drop.js';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { describeAdminActionFailure, useAdminRecoveryReporter } from '../../../core/react/bind-react.js';
import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import type { UploadInput } from '../../models.js';
export interface UploadButtonProps {
  readonly upload: (
    required: { input: UploadInput; alt?: string },
    optional?: Record<string, never>,
  ) => Promise<boolean>;
  readonly reporter?: Pick<ErrorReporter, 'record'> | undefined;
  readonly disabled?: boolean;
  readonly label?: string;
  readonly multiple?: boolean;
  /** Replacement keeps the asset's metadata, so its toolbar has no alt input to fill. */
  readonly withAlt?: boolean;
}
/** Reads a browser File at the React boundary; headless controllers only receive bytes. */
export function readMediaFile(
  { file }: { file: File },
  { signal, createReader = () => new FileReader() }: { signal?: AbortSignal; createReader?: () => FileReader } = {},
): Promise<UploadInput> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const reader = createReader();
    const abort = () => {
      reader.abort();
      reject(new Error('File read aborted'));
    };
    const cleanup = () => signal?.removeEventListener('abort', abort);
    signal?.addEventListener('abort', abort, { once: true });
    reader.onerror = () => {
      cleanup();
      reject(new Error('Failed to read file'));
    };
    reader.onload = () => {
      cleanup();
      const value = String(reader.result ?? '');
      resolve({
        filename: file.name,
        contentType: file.type,
        dataBase64: value.slice(value.indexOf(',') + 1),
      });
    };
    reader.readAsDataURL(file);
  });
}
type ReadFile = (required: { file: File }, optional?: { signal?: AbortSignal }) => Promise<UploadInput>;
/** Uploads files in order, recording each landed name in `uploaded` so a mid-batch failure
 * still reports what succeeded. Resolves false when the toolbar unmounted mid-batch. */
async function sendFiles(
  { files, signal, uploaded, alt, upload, readFile }: {
    files: readonly File[]; signal: AbortSignal; uploaded: string[]; alt: string;
    upload: UploadButtonProps['upload']; readFile: ReadFile;
  },
  _optional: Record<string, never> = {},
): Promise<boolean> {
  const trimmed = alt.trim();
  for (const file of files) {
    const input = await readFile({ file }, { signal });
    if (signal.aborted) return false;
    if (!await upload({ input, ...(trimmed ? { alt: trimmed } : {}) }))
      return false;
    if (signal.aborted) return false;
    uploaded.push(file.name);
  }
  return true;
}
function useUploadLifetime() {
  // The mount effect swaps in a fresh controller (StrictMode replays it), so handlers,
  // which only run after mount, always read a live signal.
  const lifetime = useRef(new AbortController());
  useEffect(() => {
    const abort = new AbortController(); lifetime.current = abort;
    return () => abort.abort();
  }, []);
  return lifetime;
}

function uploadLabels(props: UploadButtonProps, selectedFiles: readonly File[]) {
  return {
    withAlt: props.withAlt !== false,
    multiple: props.multiple !== false,
    chooseLabel: 'Choose file',
    altLabel: props.multiple === false ? 'Alt text' : 'Upload alt text',
    handles: props.label === 'Replace file'
      ? { toolbar: 'media-replace-toolbar', file: 'media-replace-file', alt: 'media-replace-alt', submit: 'media-replace-submit' }
      : { toolbar: 'media-upload-toolbar', file: 'media-upload-file', alt: 'media-upload-alt', submit: 'media-upload-submit' },
    selectedFileName: selectedFiles.map(file => file.name).join(', ') || 'No file chosen',
  };
}

export function useUploadButton(
  props: UploadButtonProps,
  { readFile = readMediaFile }: { readFile?: ReadFile } = {},
) {
  const inheritedReporter = useAdminRecoveryReporter();
  const reporter = props.reporter ?? inheritedReporter;
  // Advisory picker formats mirror the host's standard ceiling, including video. The
  // injected server still validates/sniffs bytes; a file picker is never a security boundary.
  const inputRef = useRef<HTMLInputElement>(null);
  const [selectedFiles, setSelectedFiles] = useState<readonly File[]>([]);
  const [alt, setAlt] = useState(''), [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null), [success, setSuccess] = useState<string | null>(null);
  const inFlight = useRef(false), lifetime = useUploadLifetime();
  // Multi-select hosts take the whole pick; single-file toolbars keep only the first.
  const limit = (files: readonly File[]) => files.slice(0, props.multiple === false ? 1 : undefined);
  function onFile(event: ChangeEvent<HTMLInputElement>) {
    if (!inFlight.current && !props.disabled) {
      setSelectedFiles(limit(Array.from(event.currentTarget.files ?? []))); setError(null); setSuccess(null);
    }
  }
  function settle({ files, uploaded }: { files: readonly File[]; uploaded: readonly string[] }, _optional: Record<string, never> = {}) {
    // Keep only failed/unattempted files: retry must not duplicate successes in a batch.
    setSelectedFiles(files.slice(uploaded.length)); setBusy(false);
    if (uploaded.length) setSuccess(`Uploaded ${uploaded.join(', ')}`);
  }
  function clearForm() {
    setAlt('');
    if (inputRef.current) inputRef.current.value = '';
  }
  async function uploadFiles(files: readonly File[]) {
    if (!files.length || inFlight.current || props.disabled) return;
    const signal = lifetime.current.signal;
    inFlight.current = true; setBusy(true); setError(null); setSuccess(null);
    const uploaded: string[] = [];
    try {
      const completed = await sendFiles({ files, signal, uploaded, alt, upload: props.upload, readFile });
      if (signal.aborted) return;
      if (completed) clearForm();
      else setError(`Upload failed for ${files[uploaded.length]!.name}`);
    } catch (error) {
      const message = 'The selected files could not be uploaded. Try uploading them again.';
      if (!signal.aborted) setError(describeAdminActionFailure({
        error, message, step: 'Upload media files', operation: 'media.upload',
      }, { reporter }));
    } finally {
      inFlight.current = false;
      if (!signal.aborted) settle({ files, uploaded });
    }
  }
  return {
    alt,
    ...uploadLabels(props, selectedFiles),
    onUpload: () => { void uploadFiles(selectedFiles); },
    onDragOver: (event: DragEvent) => { event.preventDefault(); },
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      if (inFlight.current || props.disabled) return undefined;
      const folder = mediaFolderDrop(event.dataTransfer);
      if (folder) {
        const signal = lifetime.current.signal;
        inFlight.current = true;
        setBusy(true);
        return folder.then(async ({ files, errors }) => {
          if (signal.aborted) return;
          inFlight.current = false;
          setBusy(false);
          const selected = limit(files);
          if (selected.length < files.length) errors.push('Skipped extra files: select one replacement.');
          setSelectedFiles(selected);
          await uploadFiles(selected);
          if (errors.length && !signal.aborted) setError(previous => [...errors, previous].filter(Boolean).join(' '));
        });
      }
      const files = limit(Array.from(event.dataTransfer.files)); setSelectedFiles(files); void uploadFiles(files);
      return undefined;
    },
    // An empty selection is a no-op, as on the original toolbar; Upload stays enabled.
    uploadDisabled: busy || props.disabled === true,
    setAlt: ({ value }: { value: string }) => setAlt(value),
    inputRef, onFile, error, success,
    disabled: busy || props.disabled === true,
    onPress: () => inputRef.current?.click(),
    label: props.label ?? 'Upload',
  };
}

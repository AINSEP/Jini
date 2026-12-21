import { useId, useRef, useState } from 'react';
import { parseConnectorInput, type ConnectorFilePreview, type SaveConnectorFiles } from '../catalog/connector-file.js';
import { ConnectorError } from '../core/errors.js';
import { displayConnectorEndpoint } from '../core/url.js';

export interface AddConnectorDialogProps {
  readonly save: SaveConnectorFiles;
}

export function ConnectorFailure({ error }: { error: ConnectorError | undefined }) {
  return error === undefined ? null : <p role="alert">{error.message} <code>{error.code}</code></p>;
}

function showFailure(cause: unknown): ConnectorError {
  // The host may send a generic transport exception. Keep its private details out of the dialog.
  if (cause instanceof ConnectorError) return cause;
  return new ConnectorError({ code: 'CONNECTOR_FILE_WRITE_FAILED', message: 'Could not save the connector files to your folder' });
}

export function AddConnectorDialog({ save }: AddConnectorDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [input, setInput] = useState('');
  const [preview, setPreview] = useState<ConnectorFilePreview[]>([]);
  const [error, setError] = useState<ConnectorError>();
  const [saving, setSaving] = useState(false);

  const previewInput = () => {
    try {
      setPreview(parseConnectorInput(input));
      setError(undefined);
    } catch (cause) {
      setPreview([]);
      setError(showFailure(cause));
    }
  };
  const saveInput = async () => {
    setSaving(true);
    setError(undefined);
    try {
      await save(preview.map(({ server }) => server));
      dialog.current?.close();
      setInput('');
      setPreview([]);
    } catch (cause) {
      setError(showFailure(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <button type="button" onClick={() => dialog.current?.showModal()}>Add connector</button>
      <dialog ref={dialog} aria-labelledby={titleId} onCancel={(event) => {
        // Keep the result visible while a file write is outstanding.
        if (saving) event.preventDefault();
      }}>
        <h3 id={titleId}>Add connector</h3>
        <label>
          MCP URL or JSON configuration
          <textarea value={input} disabled={saving} onChange={(event) => {
            setInput(event.target.value);
            setError(undefined);
            setPreview([]);
          }} />
        </label>
        <button type="button" onClick={previewInput} disabled={saving}>Preview</button>
        <ConnectorFailure error={error} />
        <ul>
          {preview.map(({ listing }, index) => (
            <li key={`${listing.id}:${index}`}>
              {listing.title} · {displayConnectorEndpoint({ url: listing.remoteUrl }) ?? 'Local command'}
            </li>
          ))}
        </ul>
        <button type="button" disabled={saving || preview.length === 0} onClick={() => { void saveInput(); }}>
          {saving ? 'Saving…' : 'Save to your folder'}
        </button>
        <button type="button" disabled={saving} onClick={() => dialog.current?.close()}>Cancel</button>
      </dialog>
    </>
  );
}

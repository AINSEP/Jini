/** @file Paste a URL or JSON definition, preview it, and save it to the host's connector folder. */

import { useState } from 'react';
import { parseConnectorInput, type ConnectorFilePreview, type SaveConnectorFiles } from '../catalog/connector-file.js';
import { ConnectorError } from '../core/errors.js';
import { displayConnectorEndpoint } from '../core/url.js';
import type { defaultConnectorLabels, ResolvedConnectorsCopy } from './copy.js';
import { failureText, type ConnectorErrorText } from './error-text.js';

export function ConnectorFailure({ error, errorText }: { error: ConnectorError | undefined; errorText?: ConnectorErrorText | undefined }) {
  return error === undefined ? null : <p role="alert">{failureText(error, errorText)} <code>{error.code}</code></p>;
}

function showFailure(cause: unknown): ConnectorError {
  // The host may send a generic transport exception. Keep its private details out of the dialog.
  if (cause instanceof ConnectorError) return cause;
  return new ConnectorError({ code: 'CONNECTOR_FILE_WRITE_FAILED', message: 'Could not save the connector files to your folder' });
}

export function ConnectorFilesForm({ save, copy, onDone, onSavingChange, errorText }: {
  save: SaveConnectorFiles;
  copy: Pick<ResolvedConnectorsCopy, keyof typeof defaultConnectorLabels>;
  onDone: () => void;
  /** Tells the surrounding dialog when it must stay open. */
  onSavingChange: (saving: boolean) => void;
  errorText?: ConnectorErrorText | undefined;
}) {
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
  const markSaving = (value: boolean) => {
    setSaving(value);
    onSavingChange(value);
  };
  const saveInput = async () => {
    markSaving(true);
    setError(undefined);
    try {
      await save(preview.map(({ server }) => server));
      onDone();
    } catch (cause) {
      setError(showFailure(cause));
    } finally {
      markSaving(false);
    }
  };

  return (
    <div className="jini-connectors-files">
      <label>
        {copy.configInputLabel}
        <textarea value={input} disabled={saving} onChange={(event) => {
          setInput(event.target.value);
          setError(undefined);
          setPreview([]);
        }} />
      </label>
      <button type="button" onClick={previewInput} disabled={saving}>{copy.previewAction}</button>
      <ConnectorFailure error={error} errorText={errorText} />
      <ul>
        {preview.map(({ listing }, index) => (
          <li key={`${listing.id}:${index}`}>
            {listing.title} · {displayConnectorEndpoint({ url: listing.remoteUrl }) ?? copy.localCommandLabel}
          </li>
        ))}
      </ul>
      <button type="button" disabled={saving || preview.length === 0} onClick={() => { void saveInput(); }}>
        {saving ? copy.savingAction : copy.saveToFolderAction}
      </button>
      <button type="button" disabled={saving} onClick={onDone}>{copy.cancelAction}</button>
    </div>
  );
}

import { useState } from 'react';
import type { NotesOperations } from '../wire.js';
import type { NotesUi } from './ports.js';

export function TaskArtifactDraft({ artifact, bridge, close, ui }: { artifact: { id: string; content: string; kind: string }; bridge: NotesOperations; close(): void; ui: NotesUi }) {
  const { useT, useImageSource, notesError, Glyph, RichTextEditor } = ui;
  const t = useT();
  const [body, setBody] = useState(artifact.content);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const imageSource = useImageSource({ bridge });
  const save = async () => {
    setBusy(true);
    setError('');
    try { await ui.editTaskDraft({ id: artifact.id, expected: artifact.content, content: body }); close(); }
    catch (error) { setError(notesError({ error })); }
    finally { setBusy(false); }
  };
  return <div className="jini-office-note-editor">
    <RichTextEditor translate={t} icon={Glyph} label={t(artifact.kind)} initialMarkdown={artifact.content} onChange={({ markdown }) => setBody(markdown)} imageSource={imageSource} />
    <div className="jini-office-page-actions">
      <button type="button" className="jini-office-button is-primary" disabled={busy || !body.trim() || body === artifact.content} onClick={() => void save()}><Glyph name="save-line" />{t('Save draft')}</button>
      <button type="button" className="jini-office-button" disabled={busy} onClick={close}>{t('Cancel')}</button>
    </div>
    {error && <p role="alert">{t(error)}</p>}
  </div>;
}

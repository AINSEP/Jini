import { createConsoleLogger } from '@jini-ai/core/primitives';
import { useEffect, useRef, useState } from 'react';

const logger = createConsoleLogger({ prefix: '[jini:canvas]' });

const previewPolicy = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'media-src data: blob:',
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export function ScriptPreview({ html, flush, translate = text => text }: {
  html: string;
  flush: () => Promise<string | undefined>;
  translate?: ((text: string) => string) | undefined;
}) {
  const [preview, setPreview] = useState<{ html: string; revision: number }>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const lastAuthoredHtml = useRef(html);
  const playRevision = useRef(0);

  useEffect(() => {
    // A flush may supply source before the parent re-renders. Only refresh on a new authored value.
    if (lastAuthoredHtml.current === html) return undefined;
    lastAuthoredHtml.current = html;
    // Coalesce authored edits during playback without restarting on preview DOM mutations.
    const revision = playRevision.current;
    const refresh = setTimeout(() => {
      // A subsequent reset can flush newer edits before its parent renders them.
      if (revision !== playRevision.current) return;
      setPreview(current => current && current.html !== html ? { ...current, html } : current);
    }, 250);
    return () => clearTimeout(refresh);
  }, [html]);

  async function play(): Promise<void> {
    const revision = ++playRevision.current;
    setPending(true);
    setFailed(false);
    try {
      const source = await flush() ?? html;
      setPreview({ html: source, revision });
    } catch (error) {
      // If the editor cannot export intact source, retain the last preview.
      logger.warn({ message: 'The preview source could not be exported.' }, { error });
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-label={translate('Animation controls')}>
      <button type="button" disabled={pending} onClick={() => { void play(); }}>
        {translate(preview ? 'Reset preview' : 'Play animations')}
      </button>
      {preview && (
        <button type="button" disabled={pending} onClick={() => setPreview(undefined)}>
          {translate('Stop preview')}
        </button>
      )}
      {failed && <p role="alert">{translate('The preview could not load the current source.')}</p>}
      {preview && (
        <iframe
          key={preview.revision}
          title={translate('Animation preview')}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={`<!doctype html><meta http-equiv="Content-Security-Policy" content="${previewPolicy}">${preview.html}`}
          style={{ display: 'block', width: '100%', minHeight: '20rem', border: 0 }}
        />
      )}
    </section>
  );
}

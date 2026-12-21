import { useMemo } from 'react';
import type { StickyEditorUi, StickyReadUi, StickyWindowPort } from './ports.js';
import { StickyEditor } from './StickyEditor.js';

export function StickyWindow({ bridge, ui }: { bridge: StickyWindowPort; ui: StickyEditorUi & StickyReadUi }) {
  const t = ui.useT();
  const events = useMemo(() => ({ onChanged: ({ listener }: { listener: () => void }) => bridge.onChanged(listener) }), [bridge]);
  const result = ui.useNotesRead({ bridge: events, read: bridge.read });
  const note = result?.value;
  return <main className="jini-office-sticky-window" aria-label={t('Pinned sticky')} data-color={note?.color ?? 'yellow'}>
    {note ? <StickyEditor ui={ui} note={note} save={bridge.save} close={bridge.unpin} />
      : <p role={result?.error ? 'alert' : 'status'}>{t(result?.error ?? 'Loading stickies…')}</p>}
  </main>;
}

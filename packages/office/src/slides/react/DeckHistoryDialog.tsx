import { useEffect, useState } from 'react';
import type { DeckVersion, SlideDeck } from '../../slides.js';
import { slideError } from './live-decks.js';
import type { OfficeBridge, Translate } from './ports.js';
import { layoutLabels } from './slide-design.js';
import { SlideModal } from './SlideModal.js';
import type { DeckEditorApi, DeckInternals } from './useDeckEditor.js';

function useDeckHistory(bridge: OfficeBridge['decks'], { id, revision }: SlideDeck) {
  const [result, setResult] = useState<{ revision: number; versions?: DeckVersion[]; error?: string }>();
  useEffect(() => {
    let active = true;
    void bridge.request({ type: 'history', id, revision }).then((versions) => {
      if (active) setResult({ revision, versions });
    }).catch((error: unknown) => {
      if (active) setResult({ revision, error: slideError(error, 'Could not read version history.') });
    });
    return () => { active = false; };
  }, [bridge, id, revision]);
  // A version index from one read cannot be applied after a remote change shifts the history.
  return result?.revision === revision ? result : undefined;
}

function VersionOutline({ version, t }: { version: DeckVersion; t: Translate }) {
  return <section aria-label={t('Version outline')}>
    <h3>{version.title}</h3>
    <ol>{version.slides.map(({ id, title, layout, notes }) => <li key={id}>
      <strong>{title || t('Untitled slide')}</strong> · {t(layoutLabels[layout])}
      {notes && <p>{notes}</p>}
    </li>)}</ol>
  </section>;
}

function Versions({ versions, t, busy, restore }: {
  versions: DeckVersion[]; t: Translate; busy: boolean; restore(version: number): void;
}) {
  const [selected, setSelected] = useState(0);
  if (!versions.length) return <p>{t('No earlier versions.')}</p>;
  return <>
    <label>{t('Earlier version')}<select value={selected} disabled={busy} onChange={(event) => setSelected(Number(event.currentTarget.value))}>
      {versions.map(({ title }, index) => <option key={index} value={index}>
        {t('Earlier version {position} · {title}', { position: index + 1, title })}
      </option>)}
    </select></label>
    <VersionOutline version={versions[selected]!} t={t} />
    <button type="button" className="jini-office-button is-primary" disabled={busy} onClick={() => restore(selected)}>{t('Restore this version')}</button>
  </>;
}

export function DeckHistoryDialog({ ui, t, bridge, write, run, editor, close, useDeckHistoryHook = useDeckHistory }:
  Pick<DeckInternals, 'ui' | 'bridge' | 'write' | 'run'> & {
    t: Translate; editor: DeckEditorApi; close(): void; useDeckHistoryHook?: typeof useDeckHistory;
  }) {
  const { deck, pending, draft } = editor;
  const history = useDeckHistoryHook(bridge.decks, deck);
  const title = t('Version history');
  const restore = (version: number) => void run(async () => {
    await write({ type: 'restore', id: deck.id, revision: deck.revision, version });
    close();
  });
  return <SlideModal ui={ui} title={title} onClose={close} closeDisabled={pending}>
    <h2>{title}</h2>
    {!history && <p role="status">{t('Loading earlier versions…')}</p>}
    {history?.error && <p role="alert">{t(history.error)}</p>}
    {editor.error && <p role="alert">{t(editor.error)}</p>}
    {history?.versions && <Versions key={history.revision} t={t} versions={history.versions} busy={pending || Boolean(draft)} restore={restore} />}
  </SlideModal>;
}

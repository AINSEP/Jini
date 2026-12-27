import { useState } from 'react';
import { findText } from '../text-search.js';
import { SlideModal } from './SlideModal.js';
import type { DeckEditorApi, DeckInternals } from './useDeckEditor.js';
import type { Translate } from './ports.js';

export function DeckFindDialog({ ui, t, editor, write, run, close }: Pick<DeckInternals, 'ui' | 'write' | 'run'> & {
  t: Translate; editor: DeckEditorApi; close(): void;
}) {
  const { deck, pending, draft, error, selectSlide } = editor;
  const [find, setFind] = useState('');
  const [replace, setReplace] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const query = { find, matchCase };
  // An empty regular expression would match every position instead of clearing the results.
  const matches = find.length ? findText(deck, query) : [];
  const locked = pending || Boolean(draft);
  const title = t('Find and replace');
  const replaceAll = () => run(async () => {
    // A remote update or a draft can lock the form while it is open.
    if (locked || !matches.length) return;
    await write({ type: 'replace_text', id: deck.id, revision: deck.revision, ...query, replace });
    close();
  });
  return <SlideModal ui={ui} title={title} onClose={close} closeDisabled={pending}>
    <h2>{title}</h2>
    {/* Enter in a search field must not perform a bulk replacement with the current value. */}
    <form className="jini-office-slide-find" onSubmit={(event) => event.preventDefault()}>
      <label>{t('Find')}<input value={find} maxLength={500} onChange={(event) => setFind(event.currentTarget.value)} /></label>
      <label>{t('Replace with')}<input value={replace} maxLength={6000} onChange={(event) => setReplace(event.currentTarget.value)} /></label>
      <label className="jini-office-slide-check"><input type="checkbox" checked={matchCase}
        onChange={(event) => setMatchCase(event.currentTarget.checked)} />{t('Match case')}</label>
      <div className="jini-office-slide-actions">
        <button type="button" className="jini-office-button is-primary" disabled={locked || !matches.length}
          onClick={() => void replaceAll()}>{t('Replace all')}</button>
      </div>
    </form>
    {error && <p role="alert">{t(error)}</p>}
    <p role="status">{find && t('Matching text passages: {count}', { count: matches.length })}</p>
    <ol className="jini-office-slide-find-results">
      {matches.slice(0, 200).map(({ slideId, slide, text }, index) => <li key={index}>
        <button type="button" className="jini-office-button is-tonal" disabled={locked}
          onClick={() => { selectSlide(slideId); close(); }}>{t('Slide {position} · {title}', { position: slide, title: text })}</button>
      </li>)}
    </ol>
  </SlideModal>;
}

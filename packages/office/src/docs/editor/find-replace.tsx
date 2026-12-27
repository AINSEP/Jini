import { useContext, useEffect, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { EditorCopy } from './copy.js';

type Status = { key: string; vars?: Record<string, number> };

/** Every match, found by the editor's search so that it also highlights them. */
function search(editor: Editor, query: string, matchCase: boolean) {
  editor.commands.setCaseSensitive(matchCase);
  editor.commands.setSearchTerm(query);
  return editor.storage.findAndReplace.results;
}

export function FindFields({ editor }: { editor: Editor }) {
  const [query, find] = useState('');
  const [replacement, replace] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [status, report] = useState<Status>();
  const t = useContext(EditorCopy);
  // The highlights belong to this panel.
  useEffect(() => () => { if (!editor.isDestroyed) editor.commands.setSearchTerm(''); }, [editor]);
  const matches = () => {
    const found = query ? search(editor, query, matchCase) : [];
    if (!found.length) report({ key: query ? 'No matches.' : 'Enter text to find.' });
    return found;
  };
  const next = (edit: boolean) => {
    const found = matches();
    if (!found.length) return;
    const { from, to } = editor.state.selection;
    const current = found.find((match) => match.from === from && match.to === to);
    if (edit && current) {
      editor.view.dispatch(editor.state.tr.insertText(replacement, current.from, current.to));
      return report({ key: 'Replaced match.' });
    }
    const match = found.find((result) => result.from >= to) ?? found[0]!;
    editor.chain().focus().setTextSelection(match).scrollIntoView().run();
    if (edit) return next(true);
    report({ key: 'Match {index} of {total}.', vars: { index: found.indexOf(match) + 1, total: found.length } });
  };
  const all = () => {
    const found = matches();
    if (!found.length) return;
    const transaction = editor.state.tr;
    // From the end, so that earlier positions stay right.
    for (const match of [...found].reverse()) transaction.insertText(replacement, match.from, match.to);
    editor.view.dispatch(transaction);
    report({ key: 'Replaced {count} matches.', vars: { count: found.length } });
  };
  return <div className="jini-office-docs-simple-fields" role="group" aria-label={t('Find and replace')}>
    <label>{t('Find')} <input value={query} onChange={(event) => find(event.target.value)} /></label>
    <label>{t('Replace with')} <input value={replacement} onChange={(event) => replace(event.target.value)} /></label>
    <label><input type="checkbox" checked={matchCase} onChange={(event) => setMatchCase(event.target.checked)} /> {t('Match case')}</label>
    <div><button type="button" onClick={() => next(false)}>{t('Find next')}</button>
      <button type="button" onClick={() => next(true)}>{t('Replace')}</button>
      <button type="button" onClick={all}>{t('Replace all')}</button></div>
    {status && <span role="status">{t(status.key, status.vars)}</span>}
  </div>;
}

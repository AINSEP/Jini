import { useCallback, useState } from 'react';
import type { NoteLink, NotesOperations } from '../wire.js';
import type { NotesUi } from './ports.js';

const kindLabels = { note: 'Note', task: 'Task', pdf: 'PDF', document: 'Document' } as const;

function keyOf({ kind, id }: NoteLink) {
  return `${kind}:${id}`;
}

export function NoteLinks({ links, bridge, exclude, onChange, ui }: {
  links: NoteLink[]; bridge: NotesOperations; ui: NotesUi; exclude?: string | undefined; onChange(input: { links: NoteLink[] }): void;
}) {
  const { useT, useNotesRead, linkHref, IconButton } = ui;
  const t = useT();
  const [query, setQuery] = useState('');
  const read = useCallback(() => bridge.links({ query }), [bridge, query]);
  const matches = useNotesRead({ bridge, read });
  const initial = useCallback(() => bridge.links({ query: '' }), [bridge]);
  const labels = useNotesRead({ bridge, read: initial });
  const options = (matches?.value ?? []).filter(({ id }) => id !== exclude);
  const add = ({ key }: { key: string }) => {
    const option = options.find((item) => keyOf(item) === key);
    if (!option) return;
    const { id, kind } = option;
    onChange({ links: [...links, { id, kind }] });
  };
  return <fieldset className="jini-office-note-links">
    <legend>{t('Linked records')}</legend>
    <div className="jini-office-page-actions">
      <input aria-label={t('Find a record to link')} type="search" maxLength={240} value={query} placeholder={t('Find a note, task, or Library item')}
        onChange={(event) => setQuery(event.target.value)} />
      <select value="" aria-label={t('Add link')} disabled={links.length >= 40} onChange={(event) => add({ key: event.target.value })}>
        <option value="">{t('Add link')}</option>
        {options.filter((entry) => !links.some((link) => keyOf(link) === keyOf(entry)))
          .map((entry) => <option key={keyOf(entry)} value={keyOf(entry)}>{t('{title} ({kind})', { title: entry.title, kind: t(kindLabels[entry.kind]) })}</option>)}
      </select>
    </div>
    {matches?.error && <p role="alert">{t(matches.error)}</p>}
    {!!links.length && <ul>{links.map((link) => {
      const title = labels?.value?.find((entry) => keyOf(entry) === keyOf(link))?.title
        ?? t('{kind} {id}', { kind: t(kindLabels[link.kind]), id: link.id.slice(0, 8) });
      return <li key={keyOf(link)}>
        <a href={linkHref(link)}>{title}</a>
        <IconButton label={t('Remove link to {title}', { title })} icon="link-unlink"
          onClick={() => onChange({ links: links.filter((entry) => keyOf(entry) !== keyOf(link)) })} />
      </li>;
    })}</ul>}
  </fieldset>;
}

import { useState, type KeyboardEvent, type ReactNode } from 'react';
import type { ControlProps } from './context.js';
import { isRecord, mapValueSchema, readShape } from './schema-shape.js';
import { newRow } from './structured.js';
import type { SchemaTranslate } from './types.js';

function onEnter(run: () => void) {
  return (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter') return;
    // Enter finishes the name; it must not submit a surrounding form.
    event.preventDefault();
    run();
  };
}

/** Renames on blur, so typing never re-keys the row. An empty or taken name puts the old one back. */
function NameInput({ name, taken, label, translate, rename }: {
  name: string; taken: readonly string[]; label: string; translate: SchemaTranslate; rename: (next: string) => void;
}): ReactNode {
  const [typed, setTyped] = useState<string>();
  const [refused, setRefused] = useState(false);
  const commit = (): void => {
    if (typed === undefined) return;
    const bad = typed !== name && (typed === '' || taken.includes(typed));
    setRefused(bad);
    setTyped(undefined);
    if (!bad && typed !== name) rename(typed);
  };
  return <>
    <input type="text" aria-label={label} value={typed ?? name} onChange={event => setTyped(event.currentTarget.value)}
      onBlur={commit} onKeyDown={onEnter(commit)} />
    {refused && <span role="alert">{translate('Names must be filled in and different.')}</span>}
  </>;
}

function AddEntry({ taken, field, translate, add }: {
  taken: readonly string[]; field: string; translate: SchemaTranslate; add: (name: string) => void;
}): ReactNode {
  const [name, setName] = useState('');
  const usable = name !== '' && !taken.includes(name);
  const run = (): void => {
    if (!usable) return;
    add(name);
    setName('');
  };
  const named = (text: string): string => translate(text).replace('{field}', field);
  return <>
    <input type="text" aria-label={named('New name for {field}')} placeholder={translate('Entry name')} value={name}
      onChange={event => setName(event.currentTarget.value)} onKeyDown={onEnter(run)} />
    <button type="button" aria-label={named('Add entry to {field}')} disabled={!usable} onClick={run}>{translate('Add entry')}</button>
  </>;
}

/** A free-form map: a name and a value per row. */
export function MapControl({ Field, field, shape, translate }: ControlProps): ReactNode {
  if (field.value === null) return null;
  const entries = Object.entries(isRecord(field.value) ? field.value : {});
  const names = entries.map(([name]) => name);
  const values = mapValueSchema(shape.schema);
  // Like a list, a change reports the map's own path: a cleared value must keep its row.
  const write = (next: readonly (readonly [string, unknown])[]): void =>
    field.onChange(Object.fromEntries(next), { path: field.path });
  const named = (text: string, name: string): string => translate(text).replace('{field}', field.label).replace('{name}', name);
  return <>
    <ul>{entries.map(([name, value]) => <li key={name}>
      <NameInput name={name} taken={names} translate={translate} label={named('Name of {field} entry {name}', name)}
        rename={renamed => write(entries.map(([key, item]) => [key === name ? renamed : key, item]))} />
      <Field path={[...field.path, name]} schema={values} root={field.root} label={named('{field} {name}', name)} value={value} required
        onChange={next => write(entries.map(([key, item]) => [key, key === name ? next : item]))} />
      <button type="button" aria-label={named('Remove {name} from {field}', name)}
        onClick={() => write(entries.filter(([key]) => key !== name))}>{translate('Remove')}</button>
    </li>)}</ul>
    <AddEntry taken={names} field={field.label} translate={translate}
      add={name => write([...entries, [name, newRow(readShape({ schema: values, root: field.root }))]])} />
    {!field.required && field.value !== undefined && <button type="button"
      aria-label={translate('Clear {field}').replace('{field}', field.label)}
      onClick={() => field.onChange(undefined, { path: field.path })}>{translate('Clear')}</button>}
  </>;
}

import { useState, type ReactNode } from 'react';
import { BindingDetails } from './binding-details.js';
import type { ControlProps, FieldProps } from './context.js';
import type { SchemaShape } from './schema-shape.js';
import type { SchemaBinding, SchemaBindingPort, SchemaDataOption, SchemaTranslate } from './types.js';

type Choices =
  | { readonly status: 'closed' }
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly options: readonly SchemaDataOption[] }
  | { readonly status: 'failed'; readonly message: string };

const FAILED = 'Data choices could not be loaded.';

/** A coded error from the host keeps its own text; an unexpected exception gets the plain sentence. */
function failureText({ error, translate }: { error: unknown; translate: (text: string) => string }): string {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string') return `${error.message} (${error.code})`;
  return translate(FAILED);
}

function sampleText(sample: unknown): string {
  const text = typeof sample === 'string' ? sample : JSON.stringify(sample) ?? '';
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

function ChoiceList({ translate, choices, label, pick, retry }: {
  translate: SchemaTranslate; choices: Choices; label: string; pick: (option: SchemaDataOption) => void; retry: () => void;
}): ReactNode {
  if (choices.status === 'closed') return null;
  if (choices.status === 'loading') return <p role="status">{translate('Loading data choices…')}</p>;
  if (choices.status === 'failed') return <p role="alert">{choices.message}
    {' '}<button type="button" onClick={retry}>{translate('Try again')}</button></p>;
  if (!choices.options.length) return <p role="status">{translate('No data is available for this property.')}</p>;
  return <ul aria-label={translate('Data for {field}').replace('{field}', label)}>
    {choices.options.map(option => <li key={option.path}><button type="button" onClick={() => pick(option)}>
      {option.label} <code>{option.path}</code>
      {option.sample !== undefined && <span> {sampleText(option.sample)}</span>}
    </button></li>)}
  </ul>;
}

export function BindingPicker({ Field, port, translate, field, shape, bound, written }: {
  Field: ControlProps['Field']; port: SchemaBindingPort; translate: SchemaTranslate;
  field: FieldProps; shape: SchemaShape; bound: SchemaBinding | null; written: () => void;
}): ReactNode {
  const [choices, setChoices] = useState<Choices>({ status: 'closed' });
  const open = async (): Promise<void> => {
    setChoices({ status: 'loading' });
    try {
      const options = await port.list({ path: field.path, schema: shape.source });
      // A closed or reopened picker ignores an answer it no longer waits for.
      setChoices(current => current.status === 'loading' ? { status: 'ready', options } : current);
    } catch (error) {
      setChoices(current => current.status === 'loading' ? { status: 'failed', message: failureText({ error, translate }) } : current);
    }
  };
  const write = (option: SchemaDataOption | null): void => {
    setChoices({ status: 'closed' });
    port.write({ path: field.path, option });
    written();
  };
  const toggle = (): void => { if (choices.status === 'closed') void open(); else setChoices({ status: 'closed' }); };
  const named = (text: string): string => translate(text).replace('{field}', field.label);
  return <div>
    {bound && <span>{translate('Uses data')}: {bound.label ?? bound.path} </span>}
    <button type="button" aria-expanded={choices.status !== 'closed'} aria-label={named(bound ? 'Change data for {field}' : 'Use data for {field}')}
      onClick={toggle}>{translate(bound ? 'Change data' : 'Use data')}</button>
    {bound && <button type="button" aria-label={named('Stop using data for {field}')} onClick={() => write(null)}>{translate('Stop using data')}</button>}
    <ChoiceList translate={translate} choices={choices} label={field.label} pick={write} retry={() => void open()} />
    {bound && <BindingDetails Field={Field} port={port} translate={translate} field={field} schema={shape.source}
      bound={bound} written={written} />}
  </div>;
}

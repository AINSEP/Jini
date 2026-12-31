import { useState, type ChangeEvent, type ReactNode } from 'react';
import type { ControlProps } from './context.js';
import { choiceTitle, choicesOf } from './schema-shape.js';

function aria({ id, describedBy, invalid, field }: ControlProps) {
  return { id, 'aria-describedby': describedBy, 'aria-invalid': invalid, 'aria-required': field.required };
}

/** Clearing an optional property with no default removes it; otherwise the empty text is kept. */
export function TextControl(props: ControlProps): ReactNode {
  const { field, shape } = props;
  const [editedMultiline, setEditedMultiline] = useState(false);
  const fallback = shape.schema['default'];
  const keepEmpty = field.required || fallback !== undefined;
  const value = typeof field.value === 'string' ? field.value : '';
  const placeholder = typeof fallback === 'string' ? fallback : undefined;
  const controlProps = { ...aria(props), value, placeholder, disabled: field.value === null };
  const change = (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>): void => {
    const text = event.currentTarget.value;
    field.onChange(text === '' && !keepEmpty ? undefined : text, { path: field.path });
  };

  // Keep the same textarea when an edit removes the last newline, so the field retains focus.
  if (editedMultiline || /[\r\n]/.test(value) || /[\r\n]/.test(placeholder ?? '')) {
    return <textarea {...controlProps} onChange={event => { setEditedMultiline(true); change(event); }} />;
  }
  return <input type="text" {...controlProps} onChange={change} />;
}

const toNumber = (text: string): number | undefined => text === '' ? undefined : Number(text);

export function NumberControl(props: ControlProps): ReactNode {
  const { field, shape } = props;
  const [typed, setTyped] = useState<string>();
  // Keep what the person typed ("1.50") until the value changes from somewhere else.
  const current = typeof field.value === 'number' ? field.value : undefined;
  const shown = typed !== undefined && toNumber(typed) === current ? typed : current ?? '';
  const fallback = shape.schema['default'];
  return <input type="number" step="any" {...aria(props)} value={shown} disabled={field.value === null}
    placeholder={typeof fallback === 'number' ? String(fallback) : undefined}
    onChange={event => {
      const text = event.currentTarget.value;
      setTyped(text);
      field.onChange(toNumber(text), { path: field.path });
    }} />;
}

/** A value that may be text or a number. The person says which, so "42" can stay text. */
export function TextOrNumberControl(props: ControlProps): ReactNode {
  const { field, translate } = props;
  const [chosen, setChosen] = useState<'text' | 'number'>('text');
  const kind = typeof field.value === 'number' ? 'number' : typeof field.value === 'string' ? 'text' : chosen;
  // Remember it, so clearing a number leaves the number input in place.
  if (kind !== chosen) setChosen(kind);
  const change = (next: 'text' | 'number'): void => {
    setChosen(next);
    if (field.value === undefined) return;
    const number = typeof field.value === 'string' && field.value.trim() !== '' ? Number(field.value) : NaN;
    const converted = next === 'text' ? String(field.value) : Number.isFinite(number) ? number : undefined;
    field.onChange(converted, { path: field.path });
  };
  return <>
    <select aria-label={translate('Type of {field}').replace('{field}', field.label)} value={kind} disabled={field.value === null}
      onChange={event => change(event.currentTarget.value === 'number' ? 'number' : 'text')}>
      <option value="text">{translate('Text')}</option>
      <option value="number">{translate('Number')}</option>
    </select>{' '}
    {kind === 'number' ? <NumberControl {...props} /> : <TextControl {...props} />}
  </>;
}

export function BooleanControl(props: ControlProps): ReactNode {
  const { field, shape } = props;
  const checked = field.value === undefined ? shape.schema['default'] === true : field.value === true;
  return <input type="checkbox" {...aria(props)} checked={checked} disabled={field.value === null}
    onChange={event => field.onChange(event.currentTarget.checked, { path: field.path })} />;
}

export function ChoiceControl(props: ControlProps): ReactNode {
  const { field, shape, translate } = props;
  const choices = choicesOf(shape.schema);
  const fallback = shape.schema['default'];
  const named = (choice: unknown): string => choiceTitle(shape.source, choice) ?? String(choice);
  const unset = fallback === undefined ? translate('Not set') : translate('Default ({value})').replace('{value}', named(fallback));
  return <select {...aria(props)} value={field.value === undefined || field.value === null ? '' : String(choices.indexOf(field.value))}
    disabled={field.value === null} onChange={event => {
      const index = event.currentTarget.value;
      field.onChange(index === '' ? undefined : choices[Number(index)], { path: field.path });
    }}>
    <option value="">{unset}</option>
    {choices.map((choice, index) => <option key={String(choice)} value={index}>{named(choice)}</option>)}
  </select>;
}

function parse(text: string): { ok: true; value: unknown } | { ok: false } {
  if (text.trim() === '') return { ok: true, value: undefined };
  try { return { ok: true, value: JSON.parse(text) as unknown }; }
  catch { return { ok: false }; }
}

/** The fallback for one property the form cannot draw. Commits on blur so typing never swaps the control. */
export function JsonControl(props: ControlProps & {
  /** Narrows which parsed values may be committed, and says what to enter instead. */
  readonly accepts?: { readonly test: (value: unknown) => boolean; readonly message: string };
}): ReactNode {
  const { field, id, translate, accepts } = props;
  const [typed, setTyped] = useState<string>();
  const [unparsed, setUnparsed] = useState(false);
  const commit = (): void => {
    if (typed === undefined) return;
    const result = parse(typed);
    const usable = result.ok && (accepts?.test(result.value) ?? true);
    setUnparsed(!usable);
    if (!result.ok || !usable) return;
    setTyped(undefined);
    field.onChange(result.value, { path: field.path });
  };
  const errorId = `${id}-json`;
  return <>
    <textarea {...aria(props)} aria-invalid={unparsed || props.invalid} data-unparsed={unparsed ? 'true' : undefined}
      aria-describedby={[props.describedBy, unparsed ? errorId : undefined].filter(Boolean).join(' ') || undefined}
      value={typed ?? (field.value === undefined ? '' : JSON.stringify(field.value, null, 2))}
      onChange={event => setTyped(event.currentTarget.value)} onBlur={commit} />
    {unparsed && <span id={errorId} role="alert">{translate(accepts?.message ?? 'Enter valid JSON.')}</span>}
  </>;
}

import { useState, type ReactNode } from 'react';
import { useSchemaForm, type ControlProps } from './context.js';
import { choicesOf } from './schema-shape.js';

function aria({ id, describedBy, invalid, field }: ControlProps) {
  return { id, 'aria-describedby': describedBy, 'aria-invalid': invalid, 'aria-required': field.required };
}

/** Clearing an optional property with no default removes it; otherwise the empty text is kept. */
export function TextControl(props: ControlProps): ReactNode {
  const { field, shape } = props;
  const fallback = shape.schema['default'];
  const keepEmpty = field.required || fallback !== undefined;
  return <input type="text" {...aria(props)} value={typeof field.value === 'string' ? field.value : ''}
    placeholder={typeof fallback === 'string' ? fallback : undefined} disabled={field.value === null}
    onChange={event => {
      const text = event.currentTarget.value;
      field.onChange(text === '' && !keepEmpty ? undefined : text, { path: field.path });
    }} />;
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

export function BooleanControl(props: ControlProps): ReactNode {
  const { field, shape } = props;
  const checked = field.value === undefined ? shape.schema['default'] === true : field.value === true;
  return <input type="checkbox" {...aria(props)} checked={checked} disabled={field.value === null}
    onChange={event => field.onChange(event.currentTarget.checked, { path: field.path })} />;
}

export function ChoiceControl(props: ControlProps): ReactNode {
  const { field, shape } = props;
  const { translate } = useSchemaForm();
  const choices = choicesOf(shape.schema);
  const fallback = shape.schema['default'];
  const unset = fallback === undefined ? translate('Not set') : translate('Default ({value})').replace('{value}', String(fallback));
  return <select {...aria(props)} value={field.value === undefined || field.value === null ? '' : String(choices.indexOf(field.value))}
    disabled={field.value === null} onChange={event => {
      const index = event.currentTarget.value;
      field.onChange(index === '' ? undefined : choices[Number(index)], { path: field.path });
    }}>
    <option value="">{unset}</option>
    {choices.map((choice, index) => <option key={String(choice)} value={index}>{String(choice)}</option>)}
  </select>;
}

function parse(text: string): { ok: true; value: unknown } | { ok: false } {
  if (text.trim() === '') return { ok: true, value: undefined };
  try { return { ok: true, value: JSON.parse(text) as unknown }; }
  catch { return { ok: false }; }
}

/** The fallback for one property the form cannot draw. Commits on blur so typing never swaps the control. */
export function JsonControl(props: ControlProps): ReactNode {
  const { field, id } = props;
  const { translate } = useSchemaForm();
  const [typed, setTyped] = useState<string>();
  const [unparsed, setUnparsed] = useState(false);
  const commit = (): void => {
    if (typed === undefined) return;
    const result = parse(typed);
    setUnparsed(!result.ok);
    if (!result.ok) return;
    setTyped(undefined);
    field.onChange(result.value, { path: field.path });
  };
  const errorId = `${id}-json`;
  return <>
    <textarea {...aria(props)} aria-invalid={unparsed || props.invalid} data-unparsed={unparsed ? 'true' : undefined}
      aria-describedby={[props.describedBy, unparsed ? errorId : undefined].filter(Boolean).join(' ') || undefined}
      value={typed ?? (field.value === undefined ? '' : JSON.stringify(field.value, null, 2))}
      onChange={event => setTyped(event.currentTarget.value)} onBlur={commit} />
    {unparsed && <span id={errorId} role="alert">{translate('Enter valid JSON.')}</span>}
  </>;
}

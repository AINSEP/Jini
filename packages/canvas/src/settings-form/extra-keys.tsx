import { useId, type ReactNode } from 'react';
import { useSchemaForm, type ControlProps, type FieldProps } from './context.js';
import { JsonControl } from './controls.js';
import { isRecord, readShape } from './schema-shape.js';
import type { JsonSchema } from './types.js';

type Group = Pick<FieldProps, 'path' | 'root' | 'value' | 'onChange'>;

/** Keys the fields do not draw: ones the schema does not name, or a whole value it cannot split into fields. */
function unnamed({ value, schema, hidden }: { value: unknown; schema: JsonSchema; hidden: readonly string[] }) {
  const named = isRecord(schema['properties']) ? Object.keys(schema['properties']) : [];
  const rest = Object.fromEntries(Object.entries(isRecord(value) ? value : {})
    .filter(([key]) => !named.includes(key) && !hidden.includes(key)));
  const open = !isRecord(schema['properties']) || Boolean(schema['additionalProperties']);
  return { rest, offered: open || Object.keys(rest).length > 0 };
}

/** The group with the edited keys laid over it, and every key that edit added, changed or removed. */
function merge({ value, rest, typed, hidden }: {
  value: unknown; rest: Readonly<Record<string, unknown>>; typed: Readonly<Record<string, unknown>>; hidden: readonly string[];
}) {
  const next: Record<string, unknown> = { ...(isRecord(value) ? value : {}) };
  const removed = Object.keys(rest).filter(key => !Object.hasOwn(typed, key));
  for (const key of removed) delete next[key];
  // Hidden keys belong to the caller, so typing one here changes nothing.
  const written = Object.entries(typed).filter(([key, item]) => !hidden.includes(key) && JSON.stringify(item) !== JSON.stringify(next[key]));
  for (const [key, item] of written) next[key] = item;
  return { next, changed: [...removed, ...written.map(([key]) => key)] };
}

/** A JSON box for what the fields leave out, so no property needs another editor. */
export function ExtraKeys({ Field, field, schema, label, hidden = [], useSchemaFormHook = useSchemaForm }: {
  Field: ControlProps['Field']; field: Group; schema: JsonSchema; label: string; hidden?: readonly string[];
  useSchemaFormHook?: typeof useSchemaForm;
}): ReactNode {
  const { allEdits, translate } = useSchemaFormHook();
  const id = useId();
  const { rest, offered } = unnamed({ value: field.value, schema, hidden });
  if (!allEdits || !offered) return null;
  const commit = (typed: unknown): void => {
    const { next, changed } = merge({ value: field.value, rest, typed: (typed ?? {}) as Record<string, unknown>, hidden });
    for (const key of changed) field.onChange(next, { path: [...field.path, key] });
  };
  return <div>
    <label htmlFor={id}>{label}</label> <JsonControl Field={Field} translate={translate} id={id} describedBy={undefined} invalid={false}
      shape={readShape({ schema: {}, root: field.root })}
      field={{ ...field, schema: {}, label, required: false, value: Object.keys(rest).length ? rest : undefined, onChange: commit }}
      accepts={{ test: value => value === undefined || isRecord(value), message: 'Enter a JSON object.' }} />
  </div>;
}

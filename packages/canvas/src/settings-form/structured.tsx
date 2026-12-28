import { useRef, type ReactNode } from 'react';
import type { ControlProps, FieldProps } from './context.js';
import { ExtraKeys } from './extra-keys.js';
import { isRecord, readShape, type SchemaShape } from './schema-shape.js';
import type { JsonSchema, SchemaTranslate } from './types.js';

export function labelFor({ key, schema }: { key: string; schema: unknown }): string {
  return isRecord(schema) && typeof schema['title'] === 'string' ? schema['title'] : key;
}

/** Replace or remove one key, leaving every other key (known to the schema or not) as it was. */
export function withKey(value: unknown, key: string, next: unknown): Record<string, unknown> {
  const { [key]: _old, ...rest } = isRecord(value) ? value : {};
  return next === undefined ? rest : { ...(isRecord(value) ? value : {}), [key]: next };
}

export function ObjectFields({ Field, field, schema, hidden = [] }: {
  Field: ControlProps['Field'];
  field: Pick<FieldProps, 'path' | 'root' | 'value' | 'onChange'>; schema: JsonSchema; hidden?: readonly string[];
}): ReactNode {
  const properties = isRecord(schema['properties']) ? schema['properties'] : {};
  const required = Array.isArray(schema['required']) ? schema['required'] : [];
  const value = isRecord(field.value) ? field.value : {};
  return <>{Object.entries(properties).filter(([key]) => !hidden.includes(key)).map(([key, item]) =>
    <Field key={key} path={[...field.path, key]} schema={item} root={field.root} label={labelFor({ key, schema: item })}
      value={value[key]} required={required.includes(key)}
      onChange={(next, meta) => field.onChange(withKey(field.value, key, next), meta)} />)}</>;
}

export function ObjectControl({ Field, field, shape, translate }: ControlProps): ReactNode {
  if (field.value === null) return null;
  return <>
    <ObjectFields Field={Field} field={field} schema={shape.schema} />
    <ExtraKeys Field={Field} field={field} schema={shape.schema}
      label={translate('Other properties of {field}').replace('{field}', field.label)} />
    {!field.required && field.value !== undefined && <button type="button"
      aria-label={translate('Clear {field}').replace('{field}', field.label)}
      onClick={() => field.onChange(undefined, { path: field.path })}>{translate('Clear')}</button>}
  </>;
}

/** Row identity that survives reordering, so what a row's inputs hold moves with it. */
function useRowKeys(length: number) {
  const next = useRef(0);
  const keys = useRef<number[]>([]);
  while (keys.current.length < length) keys.current.push(next.current++);
  keys.current.length = length;
  return keys.current;
}

const BLANK: Readonly<Record<SchemaShape['kind'], unknown>> = {
  text: '', number: 0, mixed: '', boolean: false, choice: undefined, list: [], map: {}, object: {}, json: null,
};

export function newRow(shape: SchemaShape): unknown {
  const fallback = shape.schema['default'];
  if (fallback !== undefined) return fallback;
  if (shape.nullable) return null;
  if (shape.kind === 'choice') return (shape.schema['enum'] as readonly unknown[] | undefined)?.[0] ?? shape.schema['const'];
  if (shape.kind === 'number') return typeof shape.schema['minimum'] === 'number' ? shape.schema['minimum'] : 0;
  return BLANK[shape.kind];
}

function move<T>(items: readonly T[], from: number, to: number): T[] {
  const copy = [...items];
  copy.splice(to, 0, ...copy.splice(from, 1));
  return copy;
}

function RowButtons({ translate, label, index, count, minimum, reorder, remove }: {
  translate: SchemaTranslate; label: string; index: number; count: number; minimum: number; reorder: (to: number) => void; remove: () => void;
}): ReactNode {
  const named = (text: string): string => translate(text).replace('{row}', label);
  return <>
    <button type="button" aria-label={named('Move {row} up')} disabled={index === 0} onClick={() => reorder(index - 1)}>{translate('Up')}</button>
    <button type="button" aria-label={named('Move {row} down')} disabled={index === count - 1} onClick={() => reorder(index + 1)}>{translate('Down')}</button>
    <button type="button" aria-label={named('Remove {row}')} disabled={count <= minimum} onClick={remove}>{translate('Remove')}</button>
  </>;
}

export function ListControl({ Field, field, shape, translate, useRowKeysHook = useRowKeys }: ControlProps & {
  useRowKeysHook?: typeof useRowKeys;
}): ReactNode {
  const items: readonly unknown[] = Array.isArray(field.value) ? field.value : [];
  const keys = useRowKeysHook(items.length);
  if (field.value === null) return null;
  const schema = shape.schema['items'];
  const minimum = typeof shape.schema['minItems'] === 'number' ? shape.schema['minItems'] : 0;
  const maximum = typeof shape.schema['maxItems'] === 'number' ? shape.schema['maxItems'] : Infinity;
  // Adding, removing and reordering change the list itself, so they report the list's own path.
  const replace = (next: readonly unknown[]): void => field.onChange(next, { path: field.path });
  return <>
    <ol>{items.map((item, index) => {
      const label = translate('{field} row {number}').replace('{field}', field.label).replace('{number}', String(index + 1));
      return <li key={keys[index]}>
        <Field path={[...field.path, index]} schema={schema} root={field.root} label={label} value={item} required
          onChange={(next, meta) => field.onChange(items.map((old, at) => at === index ? next : old), meta)} />
        <RowButtons translate={translate} label={label} index={index} count={items.length} minimum={minimum}
          reorder={to => { keys.splice(0, keys.length, ...move(keys, index, to)); replace(move(items, index, to)); }}
          remove={() => { keys.splice(index, 1); replace(items.filter((_old, at) => at !== index)); }} />
      </li>;
    })}</ol>
    <button type="button" aria-label={translate('Add row to {field}').replace('{field}', field.label)}
      disabled={items.length >= maximum}
      onClick={() => replace([...items, newRow(readShape({ schema, root: field.root }))])}>{translate('Add row')}</button>
  </>;
}

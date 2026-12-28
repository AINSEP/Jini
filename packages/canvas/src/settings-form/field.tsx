import { useId, useState, type ComponentType, type ReactNode } from 'react';
import { BindingPicker } from './binding-picker.js';
import { resolveField, samePath, useSchemaForm, type ControlProps, type FieldProps, type FormContext } from './context.js';
import { BooleanControl, ChoiceControl, JsonControl, NumberControl, TextControl, TextOrNumberControl } from './controls.js';
import { MapControl } from './map.js';
import { fitsShape, type SchemaKind, type SchemaShape } from './schema-shape.js';
import { ListControl, ObjectControl } from './structured.js';
import type { SchemaBinding, SchemaPath, SchemaProblem, SchemaTranslate } from './types.js';

/** Recursive schemas stop here and become a JSON box. */
const MAX_DEPTH = 8;

const CONTROLS: Readonly<Record<SchemaKind, ComponentType<ControlProps>>> = {
  text: TextControl, number: NumberControl, mixed: TextOrNumberControl, boolean: BooleanControl, choice: ChoiceControl,
  list: ListControl, map: MapControl, object: ObjectControl, json: JsonControl,
};

function drawnKind({ field, shape }: { field: FieldProps; shape: SchemaShape }): SchemaKind {
  if (field.path.length > MAX_DEPTH || !fitsShape({ value: field.value, shape })) return 'json';
  return shape.kind;
}

function isUnder(path: SchemaPath, parent: SchemaPath): boolean {
  return samePath(path.slice(0, parent.length), parent);
}

/** A JSON box also shows problems found inside its value. A bound field has no literal value to complain about. */
function fieldProblems(context: FormContext, { path, deep, bound }: { path: SchemaPath; deep: boolean; bound: boolean }): readonly SchemaProblem[] {
  return context.problems.filter(problem => (deep ? isUnder(problem.path, path) : samePath(problem.path, path))
    && !(bound && problem.source === 'schema'));
}

export function ProblemList({ id, problems }: { id: string; problems: readonly SchemaProblem[] }): ReactNode {
  if (!problems.length) return null;
  return <span id={id} role="alert">{problems.map(problem => problem.message).join(' ')}</span>;
}

function EmptyToggle({ field, translate }: { field: FieldProps; translate: SchemaTranslate }): ReactNode {
  return <label><input type="checkbox" checked={field.value === null}
    aria-label={translate('No value for {field}').replace('{field}', field.label)}
    onChange={event => field.onChange(event.currentTarget.checked ? null : undefined, { path: field.path })} /> {translate('No value')}</label>;
}

function binding(context: FormContext, field: FieldProps, shape: SchemaShape): { offered: boolean; bound: SchemaBinding | null } {
  const port = context.bindings;
  if (!port) return { offered: false, bound: null };
  const bound = port.read({ path: field.path });
  return { offered: bound !== null || (port.accepts?.({ path: field.path, schema: shape.source }) ?? true), bound };
}

interface Described { readonly id: string; readonly kind: SchemaKind; readonly hint: string | undefined; readonly problems: readonly SchemaProblem[] }

function describedBy({ id, hint, problems }: Described): string | undefined {
  return [hint ? `${id}-hint` : undefined, problems.length ? `${id}-problems` : undefined].filter(Boolean).join(' ') || undefined;
}

function Body({ control, field }: { control: ControlProps; field: Described }): ReactNode {
  const Control = CONTROLS[field.kind];
  const label = control.field.label;
  const notes = <>
    {field.hint && <span id={`${field.id}-hint`}>{field.hint}</span>}
    <ProblemList id={`${field.id}-problems`} problems={field.problems} />
  </>;
  if (field.kind === 'list' || field.kind === 'map' || field.kind === 'object') {
    return <fieldset id={field.id} aria-describedby={control.describedBy}><legend>{label}</legend>{notes}<Control {...control} /></fieldset>;
  }
  return <><label htmlFor={field.id}>{label}</label> <Control {...control} />{notes}</>;
}

/** Controls with no empty state of their own: once set, only removing the key restores "unset". */
function needsClear({ field, kind, shape }: { field: FieldProps; kind: SchemaKind; shape: SchemaShape }): boolean {
  if (field.required || field.value === undefined || field.value === null) return false;
  return kind === 'boolean' || kind === 'list' || (kind === 'text' && shape.schema['default'] !== undefined);
}

function ClearButton({ field, translate }: { field: FieldProps; translate: SchemaTranslate }): ReactNode {
  return <button type="button" aria-label={translate('Clear {field}').replace('{field}', field.label)}
    onClick={() => field.onChange(undefined, { path: field.path })}>{translate('Clear')}</button>;
}

/** One property: its control or bound state, hint, problems, empty choice and data picker. */
export function Field({ useSchemaFormHook = useSchemaForm, ...props }: FieldProps & { useSchemaFormHook?: typeof useSchemaForm }): ReactNode {
  const context = useSchemaFormHook();
  // The port may keep bindings outside React state, so a write re-reads it here.
  const [, setWrites] = useState(0);
  const { shape, root } = resolveField(context, props);
  const { offered, bound } = binding(context, props, shape);
  const kind = drawnKind({ field: props, shape });
  // Field ids identify controls, even when distinct paths have the same display spelling.
  const id = `${context.idPrefix}-${useId()}`;
  const problems = fieldProblems(context, { path: props.path, deep: kind === 'json', bound: bound !== null });
  const hint = typeof shape.schema['description'] === 'string' ? shape.schema['description'] : undefined;
  const described: Described = { id, kind, hint, problems };
  const control: ControlProps = {
    Field, translate: context.translate, id, field: { ...props, root }, shape, describedBy: describedBy(described), invalid: problems.length > 0,
  };
  return <div>
    {bound ? <><span>{props.label}</span><ProblemList id={`${id}-problems`} problems={problems} /></> : <>
      <Body control={control} field={described} />
      {shape.nullable && kind !== 'json' && <EmptyToggle field={props} translate={context.translate} />}
      {context.allEdits && needsClear({ field: props, kind, shape }) && <ClearButton field={props} translate={context.translate} />}
    </>}
    {offered && <BindingPicker Field={Field} port={context.bindings!} translate={context.translate} field={props} shape={shape} bound={bound} written={() => setWrites(count => count + 1)} />}
  </div>;
}

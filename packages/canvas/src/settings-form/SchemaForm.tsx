import { useId, type ReactNode } from 'react';
import { SchemaFormContext, samePath, type FormContext } from './context.js';
import { ExtraKeys } from './extra-keys.js';
import { Field, ProblemList } from './field.js';
import { schemaProblems } from './problems.js';
import { isRecord, readShape } from './schema-shape.js';
import { ObjectFields } from './structured.js';
import type {
  JsonSchema, SchemaBindingPort, SchemaForNode, SchemaPath, SchemaProblem, SchemaTranslate, SchemaValue,
} from './types.js';

export interface SchemaFormProps {
  /** An object schema. Its properties become fields. */
  readonly schema: JsonSchema;
  readonly value: SchemaValue;
  /** Receives the whole changed value and the path that was touched. Keys the schema does not name are kept. */
  readonly onChange: (value: SchemaValue, meta: { readonly path: SchemaPath }) => void;
  readonly bindings?: SchemaBindingPort | undefined;
  /** Supply a more specific schema for a property only the host understands. */
  readonly schemaFor?: SchemaForNode | undefined;
  /** Rules JSON Schema cannot express. */
  readonly validate?: ((value: SchemaValue) => readonly SchemaProblem[]) | undefined;
  /** Top-level properties to leave out. Their values are kept. */
  readonly hidden?: readonly string[] | undefined;
  readonly translate?: SchemaTranslate | undefined;
  readonly idPrefix?: string | undefined;
  /** Also offer the edits only a raw JSON editor would: unnamed keys, and unsetting any optional value. */
  readonly allEdits?: boolean | undefined;
}

const plain: SchemaTranslate = text => text;

/** The host's problems are shown only where the schema has not already said something. */
function allProblems({ schema, value, schemaFor, validate, translate }: SchemaFormProps & { translate: SchemaTranslate }): FormContext['problems'] {
  const own = schemaProblems({ schema, value }, { translate, schemaFor });
  const host = (validate?.(value) ?? []).filter(problem => !own.some(found => samePath(found.path, problem.path)));
  return [
    ...own.map(problem => ({ ...problem, source: 'schema' as const })),
    ...host.map(problem => ({ ...problem, message: translate(problem.message), source: 'host' as const })),
  ];
}

/** Problems with no field to sit beside: the whole value, or a key the form does not draw. */
function looseProblems({ problems, drawn }: { problems: FormContext['problems']; drawn: readonly string[] }): readonly SchemaProblem[] {
  return problems.filter(problem => !drawn.includes(String(problem.path[0])));
}

/** A controlled form for a JSON Schema object. It draws no styles and stores nothing itself. */
export function SchemaForm(props: SchemaFormProps): ReactNode {
  const { schema, value, onChange, bindings, schemaFor, hidden = [], translate = plain, idPrefix, allEdits } = props;
  const generated = useId();
  const prefix = idPrefix ?? generated;
  const problems = allProblems({ ...props, translate });
  const shape = readShape({ schema, root: schema }).schema;
  const properties = isRecord(shape['properties']) ? Object.keys(shape['properties']).filter(key => !hidden.includes(key)) : [];
  const loose = looseProblems({ problems, drawn: properties });
  return <SchemaFormContext.Provider value={{ idPrefix: prefix, translate, bindings, schemaFor, problems, allEdits }}>
    <ProblemList id={`${prefix}-problems`} problems={loose} />
    <ObjectFields Field={Field} schema={shape} hidden={hidden}
      field={{ path: [], root: schema, value, onChange: (next, meta) => onChange(next as SchemaValue, meta) }} />
    <ExtraKeys Field={Field} schema={shape} hidden={hidden} label={translate('Other properties')}
      field={{ path: [], root: schema, value, onChange: (next, meta) => onChange(next as SchemaValue, meta) }} />
  </SchemaFormContext.Provider>;
}

/** True while a JSON box under `element` holds text that does not parse, so the value lags what is on screen. */
export function hasUnparsedInput({ element }: { element: ParentNode }): boolean {
  return element.querySelector('[data-unparsed="true"]') !== null;
}

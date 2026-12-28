import type { ReactNode } from 'react';
import { SchemaFormContext, useSchemaForm, type ControlProps, type FieldProps } from './context.js';
import { schemaProblems } from './problems.js';
import { ObjectFields } from './structured.js';
import type { JsonSchema, SchemaBinding, SchemaBindingDetails, SchemaBindingPort, SchemaTranslate } from './types.js';

function plainSchema(translate: SchemaTranslate): JsonSchema {
  return { type: 'object', properties: {
    refresh: { type: ['string', 'number'], title: translate('Refresh') },
    selector: { type: 'string', title: translate('Selector') },
    arguments: { type: 'object', title: translate('Arguments'), additionalProperties: true },
  } };
}

function detailsOf({ refresh, selector, arguments: args }: SchemaBinding): Record<string, unknown> {
  return Object.fromEntries(Object.entries({ refresh, selector, arguments: args }).filter(([, value]) => value !== undefined));
}

export interface BindingDetailsProps {
  readonly Field: ControlProps['Field'];
  readonly port: SchemaBindingPort;
  readonly translate: SchemaTranslate;
  readonly field: FieldProps;
  readonly schema: JsonSchema;
  readonly bound: SchemaBinding;
  readonly written: () => void;
}

/** The fields under a bound property. Their values describe the binding, so they offer no data of their own. */
export function BindingDetails(
  { Field, port, translate, field, schema, bound, written, useSchemaFormHook = useSchemaForm }:
  BindingDetailsProps & { useSchemaFormHook?: typeof useSchemaForm },
): ReactNode {
  const context = useSchemaFormHook();
  const { update } = port;
  if (!update) return null;
  const details = port.detailsSchema?.({ path: field.path, schema, binding: bound }) ?? plainSchema(translate);
  const value = detailsOf(bound);
  const problems = schemaProblems({ schema: details, value }, { translate }).map(problem => ({ ...problem, source: 'schema' as const }));
  return <fieldset><legend>{translate('Data settings for {field}').replace('{field}', field.label)}</legend>
    <SchemaFormContext.Provider value={{ idPrefix: context.idPrefix, translate, problems }}>
      <ObjectFields Field={Field} schema={details} field={{ path: [], root: details, value, onChange: next => {
        update({ path: field.path, details: next as SchemaBindingDetails });
        written();
      } }} />
    </SchemaFormContext.Provider>
  </fieldset>;
}

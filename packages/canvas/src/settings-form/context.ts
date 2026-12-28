import { createContext, useContext, type ComponentType } from 'react';
import { readShape, type SchemaShape } from './schema-shape.js';
import type { JsonSchema, SchemaBindingPort, SchemaForNode, SchemaPath, SchemaProblem, SchemaTranslate } from './types.js';

export interface FormContext {
  readonly idPrefix: string;
  readonly translate: SchemaTranslate;
  readonly bindings?: SchemaBindingPort | undefined;
  readonly schemaFor?: SchemaForNode | undefined;
  /** Also offer the edits only a raw JSON editor would: unnamed keys, and unsetting any optional value. */
  readonly allEdits?: boolean | undefined;
  /** Built-in problems and the host's, already de-duplicated. */
  readonly problems: readonly (SchemaProblem & { readonly source: 'schema' | 'host' })[];
}

export const SchemaFormContext = createContext<FormContext | null>(null);

export function useSchemaForm(): FormContext {
  // Every field is rendered by SchemaForm, which provides the context.
  return useContext(SchemaFormContext)!;
}

export interface FieldProps {
  readonly path: SchemaPath;
  /** The raw property schema, resolved against `root`. */
  readonly schema: unknown;
  readonly root: JsonSchema;
  readonly label: string;
  readonly value: unknown;
  readonly required: boolean;
  /** `undefined` removes the property. */
  readonly onChange: (value: unknown, meta: { readonly path: SchemaPath }) => void;
}

export interface ControlProps {
  /** Draws a nested property. Handed in, because a group's fields and the group control contain each other. */
  readonly Field: ComponentType<FieldProps>;
  readonly translate: SchemaTranslate;
  readonly id: string;
  readonly field: FieldProps;
  readonly shape: SchemaShape;
  readonly describedBy: string | undefined;
  readonly invalid: boolean;
}

export function resolveField(context: FormContext, { path, schema, root, value }: FieldProps): { shape: SchemaShape; root: JsonSchema } {
  const own = (typeof schema === 'object' && schema !== null ? schema : {}) as JsonSchema;
  const replaced = context.schemaFor?.({ path, schema: own, value });
  return { shape: readShape({ schema: replaced ?? own, root: replaced ?? root }), root: replaced ?? root };
}

export function samePath(left: SchemaPath, right: SchemaPath): boolean {
  return left.length === right.length && left.every((part, index) => part === right[index]);
}

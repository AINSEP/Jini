import type { EnumField, SurfaceField } from '@jini-ai/core/contracts/cards';
export type { StringField, NumberField, BooleanField, EnumField, MultiEnumField, SurfaceField } from '@jini-ai/core/contracts/cards';
/**
 * @module features/mcp-ui/surfaces/fields
 *
 * The field-kind union a form is described in, and the dispatch from a kind to its control builder.
 *
 * The four kinds are `string | number | boolean | enum` — the same set a JSON-Schema-shaped tool
 * input reduces to once objects and arrays are excluded, which is deliberate: a surface built from
 * a tool's own input schema should be describable without inventing a parallel type system. Nested
 * objects and arrays are a documented gap rather than an oversight; a dialog that renders them well
 * is a different, larger component than a confirmation box.
 *
 * {@link renderFieldControl}'s switch has no `default` branch on purpose. With every case returning
 * and the union exhausted, adding a fifth kind makes this function stop satisfying its `: string`
 * return type — a compile error at the switch itself. A `default` that threw would instead move
 * that failure to runtime, and add a branch no test could reach.
 */
import { renderCheckbox } from './checkbox.js';
import { renderChoiceGroup } from './choice-group.js';
import { withoutUndefined } from '@jini-ai/core/records';
import { renderSelect } from './select.js';
import { renderTextInput, type SecretInputText } from './text-input.js';

/** Presentation the form decides for a field, not part of the field's own data. */
export interface FieldRenderOptions {
  /** The label repeats the card title: keep it as the accessible name, but don't show it twice. */
  readonly labelHidden?: boolean;
}

function base(field: SurfaceField, options: FieldRenderOptions = {}): { name: string; label: string; hint?: string; required?: boolean; disabled?: boolean; labelHidden?: boolean } {
  return { name: field.name, label: field.label, ...withoutUndefined({ source: { hint: field.hint, required: field.required, disabled: field.disabled } }), ...(options.labelHidden === true ? { labelHidden: true } : {}) };
}

/** One-of-N, drawn as radios or a select per {@link EnumField.presentation}. @complexity O(n) in the rendered length. */
function renderEnumField(field: EnumField, options: FieldRenderOptions): string {
  if (field.presentation === 'radio') {
    return renderChoiceGroup({
      ...base(field, options),
      selection: 'single',
      options: field.options,
      ...(field.value === undefined ? {} : { value: [field.value] }),
    });
  }
  return renderSelect({ ...base(field, options), options: field.options, ...withoutUndefined({ source: { value: field.value, placeholder: field.placeholder } }) });
}

/**
 * Renders the control fragment for one field, dispatching on its kind.
 *
 * @param field - See {@link SurfaceField}.
 * @param text - Optional host translations for secret reveal controls.
 * @param options - See {@link FieldRenderOptions}.
 * @returns An HTML fragment.
 * @complexity O(n) in the rendered length.
 */
export function renderFieldControl({ field }: { field: SurfaceField }, { text, options = {} }: { text?: Partial<SecretInputText> | undefined; options?: FieldRenderOptions | undefined } = {}): string {
  switch (field.kind) {
    case 'string':
      return renderTextInput({ ...base(field, options), ...text, ...withoutUndefined({ source: { value: field.value, placeholder: field.placeholder, multiline: field.multiline, rows: field.rows, secret: field.secret } }) });
    case 'number':
      return renderTextInput({ ...base(field, options), inputType: 'number', ...withoutUndefined({ source: { value: field.value, placeholder: field.placeholder, min: field.min, max: field.max, step: field.step } }) });
    case 'boolean':
      return renderCheckbox({ ...base(field, options), ...withoutUndefined({ source: { value: field.value } }) });
    case 'enum':
      return renderEnumField(field, options);
    case 'multi-enum':
      return renderChoiceGroup({ ...base(field, options), selection: 'multiple', options: field.options, ...withoutUndefined({ source: { value: field.value } }) });
  }
  return field satisfies never;
}

/** What the surface's inline script needs to read a field's value back and coerce it — the runtime half of {@link SurfaceField}, with the presentation stripped out. */
export interface FieldReadSpec {
  readonly name: string;
  readonly label: string;
  readonly kind: SurfaceField['kind'];
  readonly required: boolean;
  readonly hasSavedValue?: boolean;
  readonly requiredUnless?: { readonly field: string; readonly equals: string; readonly orPresent?: string; readonly headerNames?: readonly string[] };
  /** Require only while the controlling public field matches one of these choices. */
  readonly requiredWhen?: { readonly field: string; readonly in: readonly string[] };
  readonly hint?: string;
}

/** Projects fields to runtime validation data; conditional requirements also carry their guidance. */
export function toFieldReadSpecs({ fields }: { fields: readonly SurfaceField[] }, _optional: Record<string, never> = {}): readonly FieldReadSpec[] {
  return fields.map((field) => ({
    name: field.name,
    label: field.label,
    kind: field.kind,
    required: field.required === true,
    ...(field.requiredUnless ? { requiredUnless: field.requiredUnless } : {}),
    ...(field.requiredWhen ? { requiredWhen: field.requiredWhen } : {}),
    ...(field.kind === 'string' && field.hasSavedValue ? { hasSavedValue: true } : {}),
    ...((field.requiredUnless || field.requiredWhen) && field.hint ? { hint: field.hint } : {}),
  }));
}

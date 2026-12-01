/**
 * @module features/mcp-ui/surfaces/checkbox
 *
 * The boolean control fragment. Laid out inline (control first, label after) rather than
 * label-above like the other controls, because a checkbox's label is its hit target and stacking it
 * above leaves a lone box with nothing next to it.
 */
import { escapeHtml } from '@jini-ai/core/text';
import { fieldDescribedBy, fieldElementId, renderFieldLabel } from './document.js';

export interface CheckboxProps {
  /** HTML `name`, DOM `id` suffix, and the params key the value is posted under. */
  readonly name: string;
  readonly label: string;
  /** Initial checked state. Defaults to unchecked. */
  readonly value?: boolean;
  /** Help text, wired up with `aria-describedby`. */
  readonly hint?: string;
  /**
   * Native checkbox `required` semantics: the box must be CHECKED to submit, not merely answered.
   * That is the right meaning for the case this control exists for ("I understand this deletes the
   * record"), and the wrong meaning for a plain optional toggle — leave it off for those.
   */
  readonly required?: boolean;
  readonly disabled?: boolean;
  /** Visually hide the label (it repeats the card title); it stays the accessible name. */
  readonly labelHidden?: boolean;
  /**
   * One extra `data-*` attribute on the `<input>`, escaped like every other value. For a caller
   * that needs to look the box up by something other than its DOM `name` — e.g. the confirmation
   * surface's per-choice ids, which are caller data and may contain characters `fieldElementId`'s
   * `name` validation disallows.
   */
  readonly dataAttribute?: { readonly name: string; readonly value: string };
}

/**
 * Renders one boolean field.
 *
 * @param props - See {@link CheckboxProps}.
 * @returns An HTML fragment.
 * @complexity O(n) in the rendered length.
 */
export function renderCheckbox(props: CheckboxProps): string {
  const id = fieldElementId({ name: props.name });
  const dataAttribute =
    props.dataAttribute === undefined
      ? ''
      : ` ${escapeHtml({ text: props.dataAttribute.name })}="${escapeHtml({ text: props.dataAttribute.value })}"`;
  const attributes =
    ` id="${escapeHtml({ text: id })}" name="${escapeHtml({ text: props.name })}"` +
    (props.value === true ? ' checked' : '') +
    (props.required === true ? ' required' : '') +
    (props.disabled === true ? ' disabled' : '') +
    dataAttribute +
    fieldDescribedBy(props);
  return `<div class="mcpui-field mcpui-field-inline">\n<input class="mcpui-checkbox" type="checkbox"${attributes}>\n<span>${renderFieldLabel(props)}</span>\n</div>`;
}

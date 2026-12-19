import {
  PDFButton, PDFCheckBox, PDFDropdown, PDFHexString, PDFName, PDFOptionList, PDFRadioGroup, PDFSignature, PDFTextField,
  type PDFField, type PDFForm,
} from 'pdf-lib';
import { FileProcessingError } from '../base/contracts.js';

export type PdfFormValue = string | boolean | readonly string[] | null;
type Choice = PDFDropdown | PDFOptionList;

function choicePairs(field: Choice) {
  return field.acroField.getOptions().map(({ value, display }) => ({
    value: value.decodeText(), label: (display ?? value).decodeText(),
  }));
}

function describeChoice(field: Choice) {
  const pairs = choicePairs(field);
  const selected = field.getSelected().map(entry =>
    pairs.find(pair => pair.value === entry)?.value ?? pairs.find(pair => pair.label === entry)?.value ?? entry);
  const multiple = field.isMultiselect();
  const dropdown = field instanceof PDFDropdown;
  return {
    type: dropdown ? 'dropdown' as const : 'list' as const,
    options: pairs.map(pair => pair.value),
    optionLabels: pairs.map(pair => pair.label),
    value: multiple ? selected : selected[0] ?? null,
    editable: dropdown && field.isEditable(),
    multiple,
  };
}

function fieldDetail(field: PDFField) {
  if (field instanceof PDFTextField) return { type: 'text' as const, value: field.getText() ?? null,
    maxLength: field.getMaxLength(), multiline: field.isMultiline(), password: field.isPassword() };
  if (field instanceof PDFCheckBox) return { type: 'checkbox' as const, value: field.isChecked() };
  if (field instanceof PDFRadioGroup) return { type: 'radio' as const, options: field.getOptions(), value: field.getSelected() ?? null };
  if (field instanceof PDFDropdown || field instanceof PDFOptionList) return describeChoice(field);
  if (field instanceof PDFButton) return { type: 'button' as const, value: null };
  if (field instanceof PDFSignature) return { type: 'signature' as const, value: null };
  return { type: 'unknown' as const, value: null };
}

export function describeField(field: PDFField) {
  return { name: field.getName(), required: field.isRequired(), readOnly: field.isReadOnly(), options: [] as string[],
    ...fieldDetail(field) };
}

function invalidField(field: PDFField): never {
  throw new FileProcessingError({ code: 'denied', message: `Invalid value for PDF form field "${field.getName()}".` });
}

function applyText(field: PDFTextField, value: PdfFormValue) {
  if (value !== null && typeof value !== 'string') invalidField(field);
  const maximum = field.getMaxLength();
  if (maximum !== undefined && value !== null && value.length > maximum) invalidField(field);
  field.setText(value ?? undefined);
}

function applyRadio(field: PDFRadioGroup, value: PdfFormValue) {
  if (value === null) return field.clear();
  if (typeof value !== 'string' || !field.getOptions().includes(value)) invalidField(field);
  field.select(value);
}

function writeChoiceValues(field: Choice, values: readonly string[], indices: number[]): void {
  // Zero selections are already represented by pdf-lib's clear operation.
  if (!values.length) return;
  const { dict } = field.acroField;
  const encoded = values.map(value => PDFHexString.fromText(value));
  dict.set(PDFName.of('V'), encoded.length === 1 ? encoded[0]! : dict.context.obj(encoded));
  // Free-form dropdown values have no index in /Opt.
  if (indices.every(index => index >= 0)) dict.set(PDFName.of('I'), dict.context.obj(indices.sort((a, b) => a - b)));
  else dict.delete(PDFName.of('I'));
}

function applyChoice(field: Choice, value: PdfFormValue): () => void {
  if (typeof value === 'boolean') invalidField(field);
  const values = value === null ? [] : typeof value === 'string' ? [value] : value;
  if (values.length > 1 && !field.isMultiselect()) invalidField(field);
  if (new Set(values).size !== values.length) invalidField(field);
  const pairs = choicePairs(field);
  const indices = values.map(entry => pairs.findIndex(pair => pair.value === entry));
  if (indices.includes(-1) && !(field instanceof PDFDropdown && field.isEditable())) invalidField(field);
  field.select(indices.map((index, position) => pairs[index]?.label ?? values[position]!));
  return () => writeChoiceValues(field, values, indices);
}

function applyValue(field: PDFField, value: PdfFormValue): (() => void) | undefined {
  if (field.isReadOnly()) invalidField(field);
  if (field instanceof PDFDropdown || field instanceof PDFOptionList) return applyChoice(field, value);
  if (field instanceof PDFTextField) applyText(field, value);
  else if (field instanceof PDFRadioGroup) applyRadio(field, value);
  else if (field instanceof PDFCheckBox && (typeof value === 'boolean' || value === null)) {
    if (value) field.check();
    else field.uncheck();
  } else invalidField(field);
  return undefined;
}

export function changeFormValues(form: PDFForm, values: Readonly<Record<string, PdfFormValue>>) {
  const fields = new Map(form.getFields().map(field => [field.getName(), field]));
  return Object.entries(values).flatMap(([name, value]) => {
    const field = fields.get(name);
    if (!field) throw new FileProcessingError({ code: 'denied', message: `Unknown PDF form field "${name}".` });
    const pending = applyValue(field, value);
    return pending ? [pending] : [];
  });
}

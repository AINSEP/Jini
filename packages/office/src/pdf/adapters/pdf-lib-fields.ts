import {
  PDFButton, PDFCheckBox, PDFDropdown, PDFHexString, PDFName, PDFOptionList, PDFRadioGroup, PDFSignature, PDFTextField,
  type PDFField,
} from 'pdf-lib';
import { unsupported, type PdfFailure, type PdfField, type PdfValue } from '../index.js';
import { invalid } from './pages.js';

type Choice = PDFDropdown | PDFOptionList;

function choices({ field }: { field: Choice }) {
  return field.acroField.getOptions().map(({ value, display }) => ({
    value: value.decodeText(), label: (display ?? value).decodeText(),
  }));
}

function describeChoice({ field }: { field: Choice }) {
  const options = choices({ field });
  const multiple = field.isMultiselect();
  const values = field.getSelected().map((entry) => options.find(({ value }) => entry === value)?.value
    ?? options.find(({ label }) => entry === label)?.value ?? entry);
  const dropdown = field instanceof PDFDropdown;
  return {
    type: dropdown ? 'dropdown' as const : 'list' as const,
    options: options.map(({ value }) => value),
    optionLabels: options.map(({ label }) => label),
    value: multiple ? values : values[0] ?? null,
    editable: dropdown && field.isEditable(),
    multiple,
  };
}

export function describeField({ field }: { field: PDFField }): PdfField {
  const base = { name: field.getName(), required: field.isRequired(), readOnly: field.isReadOnly(), options: [] };
  if (field instanceof PDFTextField) return { ...base, type: 'text', value: field.getText() ?? null, maxLength: field.getMaxLength(), multiline: field.isMultiline(), password: field.isPassword() };
  if (field instanceof PDFCheckBox) return { ...base, type: 'checkbox', value: field.isChecked() };
  if (field instanceof PDFRadioGroup) return { ...base, type: 'radio', options: field.getOptions(), value: field.getSelected() ?? null };
  if (field instanceof PDFDropdown || field instanceof PDFOptionList) return { ...base, ...describeChoice({ field }) };
  if (field instanceof PDFButton) return { ...base, type: 'button', value: null };
  if (field instanceof PDFSignature) return { ...base, type: 'signature', value: null };
  return { ...base, type: 'unknown', value: null };
}

function invalidValue({ field }: { field: PDFField }) {
  return invalid({ message: `Invalid value for form field "${field.getName()}".` });
}

function fillText({ field, value }: { field: PDFTextField; value: PdfValue }) {
  if (value !== null && typeof value !== 'string') return invalidValue({ field });
  const max = field.getMaxLength();
  if (max !== undefined && value !== null && value.length > max) {
    return invalid({ message: `Text for form field "${field.getName()}" must fit within ${max} characters.` });
  }
  field.setText(value ?? undefined);
}

function fillRadio({ field, value }: { field: PDFRadioGroup; value: PdfValue }) {
  if (value === null) return field.clear();
  if (typeof value !== 'string' || !field.getOptions().includes(value)) return invalidValue({ field });
  field.select(value);
}

export type ChoiceWrite = { field: Choice; values: readonly string[] };

function fillChoice({ field, value }: { field: Choice; value: PdfValue }): ChoiceWrite | PdfFailure {
  if (typeof value === 'boolean') return invalidValue({ field });
  const values = value === null ? [] : typeof value === 'string' ? [value] : [...value];
  if (values.length > 1 && !field.isMultiselect()) return invalidValue({ field });
  if (new Set(values).size !== values.length) return invalidValue({ field });
  const options = choices({ field });
  const labels = values.map((entry) => options.find((option) => option.value === entry)?.label);
  if (labels.includes(undefined) && !(field instanceof PDFDropdown && field.isEditable())) return invalidValue({ field });
  field.select(labels.map((label, index) => label ?? values[index]!));
  return { field, values };
}

export function writeChoiceExports({ field, values }: ChoiceWrite) {
  if (!values.length) return;
  const encoded = values.map((value) => PDFHexString.fromText(value));
  const { dict } = field.acroField;
  const options = choices({ field });
  dict.set(PDFName.of('V'), encoded.length === 1 ? encoded[0]! : dict.context.obj(encoded));
  const indices = values.map((value) => options.findIndex((option) => value === option.value));
  if (indices.every((index) => index >= 0)) dict.set(PDFName.of('I'), dict.context.obj(indices.sort((a, b) => a - b)));
  else dict.delete(PDFName.of('I'));
}

export function setField({ field, value }: { field: PDFField; value: PdfValue }): ChoiceWrite | PdfFailure | void {
  if (field.isReadOnly()) return invalid({ message: `Form field "${field.getName()}" is read-only.` });
  if (field instanceof PDFTextField) return fillText({ field, value });
  if (field instanceof PDFRadioGroup) return fillRadio({ field, value });
  if (field instanceof PDFDropdown || field instanceof PDFOptionList) return fillChoice({ field, value });
  if (field instanceof PDFCheckBox) {
    if (value === false || value === null) return field.uncheck();
    if (value === true) return field.check();
    return invalidValue({ field });
  }
  return unsupported({ reason: 'unsupported-field' });
}

export function appearanceText({ field }: { field: PDFField }): string[] {
  if (field instanceof PDFTextField) return [field.getText() ?? ''];
  if (field instanceof PDFDropdown) return field.getSelected();
  if (field instanceof PDFOptionList) return field.getOptions();
  return [];
}

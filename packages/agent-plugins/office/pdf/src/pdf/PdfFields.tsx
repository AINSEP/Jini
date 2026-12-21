import type { DocumentsUi } from '../ports.js';
import type { PdfFormTarget } from '@jini-ai/office/pdf';
import { useId } from 'react';
import type { PdfField, PdfFormWidget, PdfValue } from '@jini-ai/office/pdf';

type Form = {
  values: Readonly<Record<string, PdfValue>>;
  onChange?: ((input: { name: string; value: PdfValue }) => void) | undefined;
  focused: PdfFormTarget | null;
};

const editableTypes = new Set<PdfField['type']>(['text', 'checkbox', 'radio', 'dropdown', 'list']);
const displayLabel = (field: PdfField, widget?: PdfFormWidget) => {
  const label = widget?.label ?? field.label ?? field.name;
  const option = widget?.optionLabel;
  return option && option !== label ? label + ' — ' + option : label;
};

type Entry = { field: PdfField; widget?: PdfFormWidget | undefined; index: number };

export function formWidgets(fields: readonly PdfField[]) {
  const pages = new Map<number, Entry[]>();
  for (const field of fields) {
    const widgets = field.widgets ?? [];
    const add = (page: number, index: number, widget?: PdfFormWidget) => {
      const entries = pages.get(page) ?? [];
      entries.push({ field, widget, index });
      pages.set(page, entries);
    };
    widgets.forEach((widget, index) => add(widget.page, index, widget));
    if (!widgets.length) add(0, 0);
  }
  return pages;
}

function isFocused(focused: PdfFormTarget | null, { field, index }: Entry) {
  return focused?.name === field.name && focused.widget === index;
}

type FieldControlProps = {
  ui: DocumentsUi; field: PdfField; widget?: PdfFormWidget | undefined; value: PdfValue; disabled: boolean; change: (value: PdfValue) => void; group: string;
};

function inputAttributes({ field, widget, disabled }: Pick<FieldControlProps, 'field' | 'widget' | 'disabled'>) {
  const label = displayLabel(field, widget);
  return { disabled, 'aria-label': label, title: label, 'aria-required': field.required };
}

type ControlInput = Pick<FieldControlProps, 'field' | 'value' | 'change'> & { common: ReturnType<typeof inputAttributes> };

function TextInput({ field, value, change, common }: ControlInput) {
  const optionsId = useId();
  const text = { ...common, value: typeof value === 'string' ? value : '', maxLength: field.maxLength,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => change(event.currentTarget.value) };
  if (field.multiline) return <textarea {...text} />;
  return <><input {...text} list={field.editable ? optionsId : undefined} type={field.password ? 'password' : 'text'} />
    {field.editable && <datalist id={optionsId}>
      {field.options.map((option, index) => <option key={index} value={option}>{field.optionLabels?.[index]}</option>)}
    </datalist>}
  </>;
}

function SelectInput({ field, value, change, common, t }: ControlInput & { t: ReturnType<DocumentsUi['useT']> }) {
  const selected = typeof value === 'string' ? [value] : Array.isArray(value) ? value : [];
  const indices = field.options.flatMap((option, index) => selected.includes(option) ? [String(index)] : []);
  return <select {...common} multiple={field.multiple} value={field.multiple ? indices : indices[0] ?? ''}
    onChange={(event) => {
      const values = Array.from(event.currentTarget.selectedOptions, ({ value }) => value).filter(Boolean)
        .map((index) => field.options[Number(index)]!);
      change(field.multiple ? values : values[0] ?? null);
    }}>
    {!field.multiple && <option value="">{t('Choose…')}</option>}
    {field.options.map((option, index) => <option key={index} value={index}>{field.optionLabels?.[index] ?? option}</option>)}
  </select>;
}

function FieldControl({ ui, field, widget, value, disabled, change, group }: FieldControlProps) {
  const t = ui.useT();
  const common = inputAttributes({ field, widget, disabled });
  if (field.type === 'checkbox') return <input {...common} type="checkbox" checked={value === true}
    onChange={(event) => change(event.currentTarget.checked)} />;
  if (field.type === 'radio' && widget?.option !== undefined) return <input {...common} type="radio" name={group}
    checked={value === widget.option} onChange={() => change(widget.option!)} />;
  if (field.type === 'text' || field.editable) return <TextInput {...{ field, value, change, common }} />;
  return <SelectInput {...{ field, value, change, common, t }} />;
}

function controlProps(form: Form, { field, widget }: Entry) {
  return { field, widget, value: Object.hasOwn(form.values, field.name) ? form.values[field.name]! : field.value,
    disabled: field.readOnly || !form.onChange, change: (value: PdfValue) => form.onChange?.({ name: field.name, value }) };
}

export function PdfFormPage({ ui, form, entries, group }: { ui: DocumentsUi; form: Form; entries: readonly Entry[]; group: string }) {
  return <div className="jini-office-pdf-form-layer">
    {entries.map((entry) => {
      const { field, index, widget } = entry;
      if (!widget) return null;
      const focused = isFocused(form.focused, entry);
      const editable = form.onChange && editableTypes.has(field.type);
      if (!editable && !focused) return null;
      const { x, y, width, height } = widget;
      return <div key={JSON.stringify([field.name, index])} className="jini-office-pdf-widget" data-focused={focused} data-type={field.type}
        style={{ left: x * 100 + '%', top: y * 100 + '%', width: width * 100 + '%', height: height * 100 + '%' }}>
        {editable && <FieldControl ui={ui} {...controlProps(form, entry)} group={group + field.name} />}
      </div>;
    })}
  </div>;
}

export function PdfFields({ ui, form, pages, focus }: {
  ui: DocumentsUi; form: Form; pages: ReturnType<typeof formWidgets>; focus: (field: PdfFormTarget) => void;
}) {
  const { t, number } = ui.useFormats();
  if (!pages.size) return null;
  return <section className="jini-office-pdf-fields" aria-label={t('Form fields')}>
    <h3>{t('Form fields')}</h3>
    {[...pages].sort(([a], [b]) => (a || Infinity) - (b || Infinity)).map(([page, entries]) => <section key={page}>
      <h4>{page ? t('Page {page}', { page: number(page) }) : t('Fields with no page location')}</h4>
      <ul>{entries.map((entry) => {
        const { field, index, widget } = entry;
        return <li key={JSON.stringify([field.name, index])}>
          {widget ? <button type="button" className="jini-office-sign-field-link" aria-pressed={isFocused(form.focused, entry)}
            onClick={() => focus({ name: field.name, widget: index })}>{displayLabel(field, widget)}</button>
            : <span>{displayLabel(field)}</span>}
          {!widget && form.onChange && editableTypes.has(field.type) && <FieldControl ui={ui} {...controlProps(form, entry)} group={field.name} />}
        </li>;
      })}</ul>
    </section>)}
  </section>;
}

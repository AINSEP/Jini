import type { PdfField, PdfValue } from '../index.js';

const ssnParts = ['f1_11', 'f1_12', 'f1_13'];
const w9 = /^(topmostSubform\[0\]\.Page1\[0\]\.)f1_1[123]\[0\]$/u;

function socialSecurityNumber(name: string, values: Readonly<Record<string, PdfValue>>) {
  const prefix = w9.exec(name)?.[1];
  if (!prefix) return;
  const names = ssnParts.map((part) => prefix + part + '[0]');
  const pieces = names.map((key) => values[key]);
  if (pieces.every((value, index) => typeof value === 'string' && /^\d+$/u.test(value) && value.length === [3, 2, 4][index])) {
    return { names, value: pieces.join('-') };
  }
}

function plainValue(value: PdfValue) {
  if (value === true) return 'Checked';
  if (value === false) return 'Unchecked';
  if (typeof value === 'string') return value;
  return value?.join(', ') ?? 'Cleared';
}

function readableSuggestion(suggested: string | undefined, name: string) {
  if (suggested && !suggested.includes(name) && !/topmostSubform|\[\d+\]/iu.test(suggested)) return suggested;
}

function reviewField({ field, suggested, name, value, index }: {
  field?: PdfField | undefined; suggested?: string | undefined; name: string; value: PdfValue; index: number;
}) {
  const documentLabel = field?.labelSource === 'document' ? field.label : undefined;
  const label = documentLabel ?? readableSuggestion(suggested, name) ?? field?.label ?? `Field ${index + 1} · Page 1`;
  return { label, value: field?.type === 'checkbox' && value === null ? 'Unchecked' : plainValue(value) };
}

export function formReviewRows(fields: readonly PdfField[], values: Readonly<Record<string, PdfValue>>, labels?: Readonly<Record<string, string>>) {
  const byName = new Map(fields.map((field) => [field.name, field]));
  const shown = new Set<string>();
  return Object.entries(values).flatMap(([name, value], index) => {
    if (shown.has(name)) return [];
    const ssn = socialSecurityNumber(name, values);
    if (ssn && ssn.names.every((key) => byName.has(key))) {
      for (const key of ssn.names) shown.add(key);
      return [{ label: 'Social security number', value: ssn.value }];
    }
    return [reviewField({ field: byName.get(name), suggested: labels?.[name], name, value, index })];
  });
}

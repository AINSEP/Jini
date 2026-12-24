export const pdfSigningKinds = ['signature', 'initials', 'date', 'name', 'text', 'checkbox', 'email'] as const;
export type PdfSigningKind = typeof pdfSigningKinds[number];
export const pdfSigningLabels: Record<PdfSigningKind, string> = {
  signature: 'Sign here', initials: 'Initial', date: 'Date signed', name: 'Name', text: 'Text', checkbox: 'Checkbox', email: 'Email',
};

export const pdfSigningDateFormats = ['YYYY-MM-DD', 'MM/DD/YYYY', 'DD/MM/YYYY'] as const;
export type PdfSigningDateFormat = typeof pdfSigningDateFormats[number];

const invalidDate = 'Enter a valid calendar date, such as 2026-12-09, 12/09/2026, or Dec 9, 2026.';
const months = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');

export class InvalidPdfSigningDate extends Error {
  constructor() { super(invalidDate); }
}

function dateOrder(locale?: string) {
  const formatter = new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit', calendar: 'gregory' });
  return formatter.formatToParts(new Date(2026, 11, 9)).filter(({ type }) => type === 'year' || type === 'month' || type === 'day')
    .map(({ type }) => type).join('-');
}

function numericDate(first: number, second: number, year: number, dayFirst: boolean) {
  if (first > 12 || (dayFirst && second <= 12)) return [year, second, first];
  return [year, first, second];
}

function namedMonth(name: string, locale?: string) {
  const key = name.toLocaleLowerCase(locale).replace(/\.$/u, '');
  const english = 'january february march april may june july august september october november december'.split(' ');
  if (key === 'sept') return 9;
  const index = english.findIndex((month, i) => key === month || key === months[i]);
  if (index !== -1) return index + 1;
  for (const width of ['long', 'short'] as const) {
    const format = new Intl.DateTimeFormat(locale, { month: width, calendar: 'gregory' });
    for (let month = 0; month < 12; month++) {
      if (format.format(new Date(2026, month, 1)).toLocaleLowerCase(locale).replace(/\.$/u, '') === key) return month + 1;
    }
  }
  return 0;
}

function calendarParts(input: string, dayFirst: boolean, locale?: string) {
  const yearFirst = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/u.exec(input);
  if (yearFirst) return yearFirst.slice(1).map(Number);
  const numeric = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/u.exec(input);
  if (numeric) return numericDate(Number(numeric[1]), Number(numeric[2]), Number(numeric[3]), dayFirst);
  const named = /^(?:(\p{L}+\.?)\s+(\d{1,2})|(\d{1,2})\s+(?:de\s+)?(\p{L}+\.?))(?:,?\s+)(?:de\s+)?(\d{4})$/iu.exec(input);
  if (named) return [Number(named[5]), namedMonth((named[1] ?? named[4])!, locale), Number(named[2] ?? named[3])];
  throw new InvalidPdfSigningDate();
}

function localDisplayFormat(order: string): PdfSigningDateFormat {
  return order.startsWith('month') ? 'MM/DD/YYYY' : order.startsWith('day') ? 'DD/MM/YYYY' : 'YYYY-MM-DD';
}

/** Accept ISO calendar dates, or a date already written in this field's format. */
export function formatPdfSigningDate(input: string, format?: PdfSigningDateFormat, locale?: string) {
  const order = dateOrder(locale);
  const output = format ?? localDisplayFormat(order);
  const [y, m, d] = calendarParts(input.trim(), (output === 'DD/MM/YYYY') || (output === 'YYYY-MM-DD' && order.startsWith('day')), locale);
  const year = String(y).padStart(4, '0');
  const month = String(m).padStart(2, '0');
  const day = String(d).padStart(2, '0');
  const date = new Date(`${year}-${month}-${day}T00:00:00Z`);
  if (!y || date.getUTCFullYear() !== y || date.getUTCMonth() + 1 !== m || date.getUTCDate() !== d) throw new InvalidPdfSigningDate();
  return output === 'MM/DD/YYYY' ? `${month}/${day}/${year}` : output === 'DD/MM/YYYY' ? `${day}/${month}/${year}` : `${year}-${month}-${day}`;
}

export const pdfSignatureFonts = ['Great Vibes', 'Allura', 'Sacramento'] as const;
export type PdfSignatureFont = typeof pdfSignatureFonts[number];

/** Fractions of the visible, rotated page, measured from the top-left corner. */
export interface PdfSigningRect { x: number; y: number; width: number; height: number }
export interface PdfSigningPosition extends PdfSigningRect { page: number }
export interface PdfSigningSuggestion extends PdfSigningPosition {
  source: 'widget' | 'text';
  kind: 'signature' | 'date';
  label: string;
}
export type PdfSignatureImage = { kind: 'image'; png: string };
export type PdfSignatureAppearance =
  | { kind: 'type'; name: string; initials: string; font: PdfSignatureFont }
  | { kind: 'draw' | 'upload'; name: string; signature: PdfSignatureImage; initials: PdfSignatureImage };

export type PdfSigningValue =
  | { kind: 'mark'; appearanceId: string; at: string }
  | { kind: 'text'; text: string; at: string }
  | { kind: 'checkbox'; checked: boolean; at: string };

export interface PdfSigningFieldInput extends PdfSigningPosition {
  kind: PdfSigningKind;
  label?: string | undefined;
  dateFormat?: PdfSigningDateFormat | undefined;
  signer: string;
  required: boolean;
  blank?: { id: string; fontSize: number } | undefined;
  /** The printed text beside the blank this field was placed on. Read from the page; no tool input accepts it. */
  caption?: string | undefined;
}
export interface PdfSigningField extends PdfSigningFieldInput {
  id: string;
  value?: PdfSigningValue | undefined;
}
export interface PdfSigningCertificate {
  id: string;
  finalizedAt: string;
  sourceHash: string;
}
export interface PdfSignInput {
  bytes: Uint8Array;
  fields: readonly PdfSigningField[];
  appearances: Readonly<Record<string, PdfSignatureAppearance>>;
  certificate: PdfSigningCertificate;
  includeCertificate?: boolean | undefined;
}

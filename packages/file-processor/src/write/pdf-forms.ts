import { EncryptedPDFError, PDFBool, PDFDict, PDFDocument, PDFDropdown, PDFForm, PDFName, PDFOptionList, PDFSignature, PDFTextField, StandardFonts, type PDFField, type PDFFont, type PDFObject } from 'pdf-lib';
import { FileProcessingError, type FileOperationOptions, type FileWriteLimits, type WrittenFile } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';
import { hasPdfEncryptionTrailer, hasPdfEnvelope } from '../base/pdf-envelope.js';
import { checkInputs, writeBounded, writeBudget } from './limits.js';
import { embedTextFont, savePdf, mime } from './pdf-write-primitives.js';
import { changeFormValues, type PdfFormValue } from './pdf-form-fields.js';
import { formWidgetDetails } from './pdf-form-widgets.js';

export class PdfEditError extends FileProcessingError {
  readonly reason: 'encrypted' | 'signed' | 'malformed' | 'xfa' | 'unsupported-glyph';

  constructor(reason: PdfEditError['reason'], message: string, cause?: unknown) {
    super({ code: 'denied', message, cause });
    this.reason = reason;
  }
}

async function loadPdf(bytes: Uint8Array): Promise<PDFDocument> {
  if (!hasPdfEnvelope(bytes)) throw new PdfEditError('malformed', 'The input PDF is malformed and could not be opened.');
  // An encrypted object can produce a parser error before pdf-lib reports the encryption flag.
  if (hasPdfEncryptionTrailer(bytes)) throw new PdfEditError('encrypted', 'Encrypted PDFs cannot be edited or merged.');
  try {
    return await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  } catch (cause) {
    // The published downlevel Error subclass loses its prototype in Node.
    if (cause instanceof Error && cause.message === new EncryptedPDFError().message) {
      throw new PdfEditError('encrypted', 'Encrypted PDFs cannot be edited or merged.', cause);
    }
    throw new PdfEditError('malformed', 'The input PDF is malformed and could not be opened.', cause);
  }
}

function isSignature(object: unknown): boolean {
  return object instanceof PDFDict && object.has(PDFName.of('ByteRange')) && object.has(PDFName.of('Contents'));
}

function signatureProtection(pdf: PDFDocument): 'certified' | 'signed' | undefined {
  const permissions = pdf.catalog.lookup(PDFName.of('Perms'));
  if (permissions instanceof PDFDict && permissions.has(PDFName.of('DocMDP'))) return 'certified';
  // Rewriting a signed PDF invalidates the signature byte ranges.
  if (pdf.context.enumerateIndirectObjects().some(([, object]) => isSignature(object))) return 'signed';
  const acro = pdf.catalog.getAcroForm();
  if (acro && PDFForm.of(acro, pdf).getFields().some(field => field instanceof PDFSignature && isSignature(field.acroField.V()))) {
    return 'signed';
  }
}

export async function loadEditablePdf(bytes: Uint8Array): Promise<PDFDocument> {
  const pdf = await loadPdf(bytes);
  const protection = signatureProtection(pdf);
  if (protection === 'certified') {
    throw new PdfEditError('signed', 'A certified PDF with document modification restrictions cannot be edited or merged.');
  }
  if (protection === 'signed') {
    throw new PdfEditError('signed', 'Digitally signed PDFs cannot be edited or merged.');
  }
  return pdf;
}

function fieldWidgets(pdf: PDFDocument, form: PDFForm): Set<PDFObject> {
  const widgets = new Set<PDFObject>();
  for (const field of form.getFields()) {
    for (const { dict } of field.acroField.getWidgets()) {
      widgets.add(dict);
      const ref = pdf.context.getObjectRef(dict);
      if (ref) widgets.add(ref);
    }
  }
  return widgets;
}

function removeFlattenedWidgets(pdf: PDFDocument, widgets: Set<PDFObject>): void {
  for (const { node } of pdf.getPages()) {
    const annotations = node.Annots();
    if (!annotations) continue;
    // Separate widget refs can survive pdf-lib flattening. Keep unrelated annotations intact.
    for (let index = annotations.size() - 1; index >= 0; index--) {
      if (widgets.has(annotations.get(index))) annotations.remove(index);
    }
  }
}

function appearanceText(field: PDFField): readonly string[] {
  if (field instanceof PDFTextField) return [field.getText() ?? ''];
  if (field instanceof PDFDropdown) return field.getSelected();
  if (field instanceof PDFOptionList) return field.getOptions();
  return [];
}

function fontCovers(font: PDFFont, values: readonly string[]): boolean {
  const codes = new Set(font.getCharacterSet());
  return values.every(value => Array.from(value.replace(/[\r\n\t]/gu, '')).every(char => codes.has(char.codePointAt(0)!)));
}

async function updateFormAppearances(pdf: PDFDocument, form: PDFForm, fontBytes?: Uint8Array): Promise<void> {
  const fields = form.getFields().filter(field => field.needsAppearancesUpdate());
  if (!fields.length) return;
  const values = fields.flatMap(appearanceText);
  const standard = await pdf.embedFont(StandardFonts.Helvetica);
  // Preserve existing appearances and embed the Unicode font only when a dirty field needs it.
  const font = fontBytes || !fontCovers(standard, values) ? await embedTextFont(pdf, fontBytes) : standard;
  if (!fontCovers(font, values)) {
    throw new PdfEditError('unsupported-glyph', 'The PDF form contains text outside the available appearance font.');
  }
  form.updateFieldAppearances(font);
}

export async function flattenForm(pdf: PDFDocument, fontBytes?: Uint8Array): Promise<void> {
  const acroForm = pdf.catalog.getAcroForm();
  if (!acroForm) return;
  const form = PDFForm.of(acroForm, pdf);
  prepareAcroForm(pdf, form);
  await updateFormAppearances(pdf, form, fontBytes);
  flattenAppearances(pdf, form);
}

function flattenAppearances(pdf: PDFDocument, form: PDFForm): void {
  const widgets = fieldWidgets(pdf, form);
  try {
    form.flatten({ updateFieldAppearances: false });
  } catch (cause) {
    if (cause instanceof FileProcessingError) throw cause;
    throw new FileProcessingError({ code: 'denied', message: 'The PDF form field appearances could not be flattened.', cause });
  }
  removeFlattenedWidgets(pdf, widgets);
}

export async function flattenPdf(
  { bytes, appearanceFont }: { bytes: Uint8Array; appearanceFont?: Uint8Array }, { limits = {}, ...options }: FileOperationOptions & { limits?: FileWriteLimits } = {},
): Promise<WrittenFile> {
  const budget = writeBudget(limits);
  checkInputs({ inputs: appearanceFont ? [bytes, appearanceFont] : [bytes], budget });
  return writeBounded({ mime, format: 'flattened PDF', budget, encode: async () => {
    const pdf = await loadEditablePdf(bytes);
    requireWithin({ count: pdf.getPageCount(), max: budget.maxPages, message: 'The PDF contains too many pages to flatten.' });
    options.signal?.throwIfAborted();
    await flattenForm(pdf, appearanceFont);
    return savePdf({ pdf, emptyMessage: 'The PDF to flatten must contain at least one page.' });
  } }, options);
}

function hasAcroFormFallback(pdf: PDFDocument, form: PDFForm): boolean {
  if (pdf.catalog.lookup(PDFName.of('NeedsRendering')) === PDFBool.True) return false;
  const widgets = fieldWidgets(pdf, form);
  return pdf.getPages().some(page => page.node.Annots()?.asArray().some(annotation => widgets.has(annotation)));
}

export function prepareAcroForm(pdf: PDFDocument, form: PDFForm): void {
  if (!form.hasXFA()) return;
  // The editable fallback needs live widgets and must be the active rendering representation.
  if (!hasAcroFormFallback(pdf, form)) {
    throw new PdfEditError('xfa', 'XFA PDF forms without AcroForm fallback cannot be edited.');
  }
  form.deleteXFA();
}

type PdfEditOptions = FileOperationOptions & { limits?: FileWriteLimits };
type PdfFormInput = { bytes: Uint8Array; appearanceFont?: Uint8Array };

function readPdfDate(read: () => Date | undefined) {
  try { return read()?.toISOString(); } catch { return undefined; }
}

function pdfMetadata(pdf: PDFDocument) {
  return { title: pdf.getTitle(), author: pdf.getAuthor(), subject: pdf.getSubject(), keywords: pdf.getKeywords(),
    producer: pdf.getProducer(), creator: pdf.getCreator(), createdAt: readPdfDate(() => pdf.getCreationDate()),
    modifiedAt: readPdfDate(() => pdf.getModificationDate()) };
}

export async function inspectPdfForm({ bytes }: { bytes: Uint8Array }, options: PdfEditOptions = {}) {
  const budget = writeBudget(options.limits ?? {});
  checkInputs({ inputs: [bytes], budget });
  options.signal?.throwIfAborted();
  let pdf: PDFDocument;
  try {
    pdf = await loadPdf(bytes);
  } catch (error) {
    if (error instanceof PdfEditError && error.reason === 'encrypted') {
      return { pageCount: null, encrypted: true, signed: null, xfa: null, acroFormFallback: null,
        fields: [], pageSizes: [], metadata: {} };
    }
    throw error;
  }
  requireWithin({ count: pdf.getPageCount(), max: budget.maxPages, message: 'The PDF contains too many pages to inspect.' });
  return describePdfForm(pdf);
}

function describePdfForm(pdf: PDFDocument) {
  const acro = pdf.catalog.getAcroForm();
  const form = acro ? PDFForm.of(acro, pdf) : undefined;
  const xfa = form?.hasXFA() ?? false;
  return {
    pageCount: pdf.getPageCount(), encrypted: false, signed: !!signatureProtection(pdf), xfa,
    acroFormFallback: !!form && xfa && hasAcroFormFallback(pdf, form),
    metadata: pdfMetadata(pdf), ...formWidgetDetails(pdf, form),
  };
}

export async function fillPdfForm(
  { bytes, appearanceFont, values, flatten = false }: PdfFormInput & {
    values: Readonly<Record<string, PdfFormValue>>; flatten?: boolean;
  },
  { limits = {}, ...options }: PdfEditOptions = {},
): Promise<WrittenFile> {
  const budget = writeBudget(limits);
  checkInputs({ inputs: [bytes, JSON.stringify(values), ...(appearanceFont ? [appearanceFont] : [])], budget });
  return writeBounded({ mime, format: 'filled PDF', budget, encode: async () => {
    const pdf = await loadEditablePdf(bytes);
    requireWithin({ count: pdf.getPageCount(), max: budget.maxPages, message: 'The PDF contains too many pages to fill.' });
    const acro = pdf.catalog.getAcroForm();
    if (!acro) throw new FileProcessingError({ code: 'denied', message: 'The PDF has no AcroForm fields.' });
    const form = PDFForm.of(acro, pdf);
    prepareAcroForm(pdf, form);
    const pending = changeFormValues(form, values);
    await updateFormAppearances(pdf, form, appearanceFont);
    // Generate appearances with display labels before restoring the underlying export values.
    for (const commitValue of pending) commitValue();
    if (flatten) flattenAppearances(pdf, form);
    return savePdf({ pdf, emptyMessage: 'The filled PDF must contain at least one page.' });
  } }, options);
}

export interface PdfPageRange {
  readonly start: number;
  readonly end: number;
}

function splitPageCount(ranges: readonly PdfPageRange[], total: number): number {
  if (!ranges.length || ranges.some(({ start, end }) => !Number.isSafeInteger(start)
    || !Number.isSafeInteger(end) || start < 1 || start > end || end > total)) {
    throw new FileProcessingError({ code: 'denied', message: 'Select one or more valid inclusive PDF page ranges.' });
  }
  return ranges.reduce((count, { start, end }) => count + end - start + 1, 0);
}

export async function splitPdf(
  { bytes, appearanceFont, ranges }: PdfFormInput & { ranges: readonly PdfPageRange[] },
  { limits = {}, ...options }: PdfEditOptions = {},
): Promise<readonly WrittenFile[]> {
  const budget = writeBudget(limits);
  checkInputs({ inputs: appearanceFont ? [bytes, appearanceFont] : [bytes], budget });
  options.signal?.throwIfAborted();
  const source = await loadEditablePdf(bytes);
  const count = splitPageCount(ranges, source.getPageCount());
  requireWithin({ count, max: budget.maxPages, message: 'The split outputs would contain too many PDF pages.' });
  await flattenForm(source, appearanceFont);
  let length = 0;
  const outputs: WrittenFile[] = [];
  for (const { start, end } of ranges) {
    const output = await writeBounded({ mime, format: 'split PDF', budget, encode: async () => {
      const pdf = await PDFDocument.create();
      const indices = Array.from({ length: end - start + 1 }, (_, index) => index + start - 1);
      for (const page of await pdf.copyPages(source, indices)) pdf.addPage(page);
      return savePdf({ pdf, emptyMessage: 'A split range must contain at least one page.' });
    } }, options);
    length += output.bytes.byteLength;
    requireWithin({ count: length, max: budget.maxOutputBytes, message: 'The split outputs exceed the output byte limit.' });
    outputs.push(output);
  }
  return outputs;
}

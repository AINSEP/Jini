import {
  PDFForm, PDFName, PDFRef, PDFSignature, StandardFonts, popGraphicsState, pushGraphicsState, rotateDegrees, translate,
  type PDFDocument, type PDFFont, type PDFPage, type PDFWidgetAnnotation,
} from 'pdf-lib';
import { FileProcessingError, type FileOperationOptions, type FileWriteLimits, type WrittenFile } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';
import type { PdfViewerBounds } from '../read/pdf-viewer.js';
import { checkInputs, writeBounded, writeBudget } from './limits.js';
import { flattenForm, loadEditablePdf } from './pdf-forms.js';
import { signingPageGeometry, signingViewerRect } from './pdf-signing-geometry.js';
import { embedTextFont, mime, savePdf, wrapLine } from './pdf-write-primitives.js';

type PdfSigningKind = 'signature' | 'initials' | 'date' | 'name' | 'text' | 'checkbox' | 'email';
type MarkImage = { readonly png: string | Uint8Array };

export type PdfSignatureAppearance =
  | { readonly kind: 'type'; readonly name: string; readonly initials: string; readonly font?: string }
  | { readonly kind: 'draw' | 'upload'; readonly name: string; readonly signature: MarkImage; readonly initials: MarkImage };

export interface PdfSigningField extends PdfViewerBounds {
  readonly id: string;
  readonly page: number;
  readonly kind: PdfSigningKind;
  readonly signer: string;
  readonly required: boolean;
  readonly blank?: { readonly fontSize: number };
  readonly value?:
    | { readonly kind: 'mark'; readonly appearanceId: string; readonly at: string }
    | { readonly kind: 'text'; readonly text: string; readonly at: string }
    | { readonly kind: 'checkbox'; readonly checked: boolean; readonly at: string };
}

export interface PdfSignInput {
  readonly bytes: Uint8Array;
  readonly fields: readonly PdfSigningField[];
  readonly appearances: Readonly<Record<string, PdfSignatureAppearance>>;
  readonly certificate: { readonly id: string; readonly finalizedAt: string; readonly sourceHash: string };
  readonly includeCertificate?: boolean;
  readonly appearanceFont?: Uint8Array;
  readonly signatureFonts?: Readonly<Record<string, Uint8Array>>;
}

type SignOptions = FileOperationOptions & { limits?: FileWriteLimits };

function signatures(pdf: PDFDocument) {
  const acro = pdf.catalog.getAcroForm();
  return acro ? PDFForm.of(acro, pdf).getFields().filter(field => field instanceof PDFSignature) : [];
}

function signingPageIndex(pdf: PDFDocument) {
  const pages = pdf.getPages().map((page, index) => ({ page, number: index + 1 }));
  const byRef = new Map(pages.map(entry => [entry.page.ref, entry]));
  const byWidget = new Map(pages.flatMap(entry => (entry.page.node.Annots()?.asArray() ?? [])
    .map(ref => [pdf.context.lookup(ref), entry] as const)));
  return { byRef, byWidget };
}

function signaturePosition(widget: PDFWidgetAnnotation, index: ReturnType<typeof signingPageIndex>) {
  const ref = widget.P();
  const entry = (ref && index.byRef.get(ref)) ?? index.byWidget.get(widget.dict);
  if (!entry) return [];
  const { x, y, width, height } = widget.getRectangle();
  const { toViewer } = signingPageGeometry(entry.page);
  const rect = signingViewerRect(toViewer(x, y), toViewer(x + width, y + height));
  return rect ? [{ ...rect, page: entry.number }] : [];
}

export async function findPdfSignatureWidgets({ bytes }: { bytes: Uint8Array }, options: SignOptions = {}) {
  const budget = writeBudget(options.limits ?? {});
  checkInputs({ inputs: [bytes], budget });
  options.signal?.throwIfAborted();
  const pdf = await loadEditablePdf(bytes);
  requireWithin({ count: pdf.getPageCount(), max: budget.maxPages, message: 'The PDF contains too many pages to inspect.' });
  const index = signingPageIndex(pdf);
  return signatures(pdf).flatMap(field => field.acroField.getWidgets().flatMap(widget =>
    signaturePosition(widget, index).map(rect => ({ ...rect, source: 'widget' as const,
      kind: 'signature' as const, label: field.getName().slice(0, 120) })))).slice(0, 200);
}

function omitEmptySignatureWidgets(pdf: PDFDocument) {
  for (const field of signatures(pdf)) {
    const widgets = field.acroField.getWidgets();
    const blank = widgets.filter(widget => !(widget.AP()?.get(PDFName.of('N')) instanceof PDFRef));
    const dictionaries = new Set(blank.map(widget => widget.dict));
    for (const page of pdf.getPages()) {
      const annots = page.node.Annots();
      if (!annots) continue;
      for (let index = annots.size() - 1; index >= 0; index--) {
        if (dictionaries.has(annots.lookup(index) as typeof blank[number]['dict'])) annots.remove(index);
      }
    }
    // Widgets without an appearance have no printable content to flatten.
    if (blank.length && blank.length === widgets.length) pdf.catalog.getAcroForm()?.removeField(field.acroField);
    else for (const widget of blank.reverse()) field.acroField.removeWidget(widgets.indexOf(widget));
  }
  pdf.catalog.getAcroForm()?.dict.delete(PDFName.of('SigFlags'));
}

function signingFonts(pdf: PDFDocument, input: PdfSignInput) {
  type Font = { face: PDFFont; codes: Set<number> };
  const cache = new Map<string, Promise<Font>>();
  const standard = pdf.embedFont(StandardFonts.Helvetica);
  const cacheFont = (key: string, load: () => Promise<PDFFont>) => {
    const cached = cache.get(key) ?? load().then(face => ({ face, codes: new Set(face.getCharacterSet()) }));
    cache.set(key, cached);
    return cached;
  };
  return async (text: string, name?: string) => {
    const custom = name && input.signatureFonts?.[name];
    const preferred = custom
      ? await cacheFont(name!, () => embedTextFont(pdf, custom, false))
      : await cacheFont('', () => standard);
    const covers = (font: Font) => [...text].every(char => font.codes.has(char.codePointAt(0)!));
    if (covers(preferred)) return preferred.face;
    const unicode = await cacheFont('\0', () => embedTextFont(pdf, input.appearanceFont));
    if (covers(unicode)) return unicode.face;
    throw new FileProcessingError({ code: 'denied', message: 'A signing field contains characters unavailable in the supplied PDF fonts.' });
  };
}

type Drawing = { page: PDFPage; width: number; height: number; fontFor: ReturnType<typeof signingFonts> };

async function drawFieldText(drawing: Drawing, text: string, style?: string, blankSize?: number) {
  const { page, width, height, fontFor } = drawing;
  const font = await fontFor(text, style);
  const inline = text.replace(/\s+/gu, ' ');
  const unitWidth = font.widthOfTextAtSize(inline, 1) || 1;
  if (blankSize !== undefined) {
    page.drawText(inline, { x: 0, y: 1.5, size: Math.min(blankSize, width / unitWidth), font });
    return;
  }
  const inset = Math.min(3, width / 12, height / 12);
  const size = Math.min((height - inset * 2) / font.heightAtSize(1), (width - inset * 2) / unitWidth, style ? 48 : 18);
  const ascent = font.heightAtSize(size, { descender: false });
  const fullHeight = font.heightAtSize(size);
  page.drawText(inline, { x: inset, y: (height + fullHeight) / 2 - ascent, size, font });
}

function drawCheck(drawing: Drawing) {
  const { width, height, page } = drawing;
  const size = Math.min(width, height);
  const corner = { x: size * 0.42, y: height / 2 - size * 0.20 };
  page.drawLine({ start: { x: size * 0.17, y: height / 2 }, end: corner, thickness: size / 12 });
  page.drawLine({ start: corner, end: { x: size * 0.83, y: height / 2 + size * 0.27 }, thickness: size / 12 });
}

async function drawMark(drawing: Drawing, field: PdfSigningField, appearance: PdfSignatureAppearance | undefined) {
  if (!appearance) throw new FileProcessingError({ code: 'denied', message: 'A PDF signing appearance is missing.' });
  const initials = field.kind === 'initials';
  if (appearance.kind === 'type') return drawFieldText(drawing, initials ? appearance.initials : appearance.name, appearance.font);
  const { page, width, height } = drawing;
  const bytes = (initials ? appearance.initials : appearance.signature).png;
  const image = await page.doc.embedPng(bytes);
  const frame = image.scaleToFit(width * 0.96, height * 0.96);
  page.drawImage(image, { ...frame, x: (width - frame.width) / 2, y: (height - frame.height) / 2 });
}

async function applySigningField(pdf: PDFDocument, field: PdfSigningField, input: PdfSignInput, fontFor: Drawing['fontFor']) {
  const { value } = field;
  if (!value) return;
  const page = pdf.getPage(field.page - 1);
  const geometry = signingPageGeometry(page);
  const [x, y] = geometry.toPage(field.x, field.y + field.height);
  const drawing = { page, fontFor, width: field.width * geometry.width, height: field.height * geometry.height };
  page.pushOperators(pushGraphicsState(), translate(x, y), rotateDegrees(geometry.angle));
  switch (value.kind) {
    case 'mark': await drawMark(drawing, field, input.appearances[value.appearanceId]); break;
    case 'text': await drawFieldText(drawing, value.text, undefined, field.blank?.fontSize); break;
    case 'checkbox': if (value.checked) drawCheck(drawing); break;
  }
  page.pushOperators(popGraphicsState());
}

function auditLines({ certificate, fields }: PdfSignInput) {
  return [
    'Electronic signatures and field completion',
    'Record ID  ' + certificate.id,
    'Finalized (UTC)  ' + certificate.finalizedAt,
    'Original PDF SHA-256  ' + certificate.sourceHash,
    '',
    ...fields.flatMap(field => [
      `Page ${field.page} | ${field.kind} | ${field.required ? 'Required' : 'Optional'}`,
      `Signer: ${field.signer} | ${field.value ? 'Applied ' + field.value.at : 'Unfilled'}`,
      '',
    ]),
  ];
}

async function appendSigningAudit(pdf: PDFDocument, input: PdfSignInput, fontFor: Drawing['fontFor'], maxPages: number) {
  let page: PDFPage | undefined;
  let y = 0;
  for (const text of auditLines(input)) {
    const font = await fontFor(text);
    for (const line of wrapLine(text, 504, chunk => font.widthOfTextAtSize(chunk, 10))) {
      // The audit section also contributes to the output page budget.
      if (!page || y < 54) {
        requireWithin({ count: pdf.getPageCount() + 1, max: maxPages, message: 'The signed copy exceeds the PDF page limit.' });
        page = pdf.addPage([612, 792]);
        page.drawText('Signing certificate', { x: 54, y: 730, size: 23, font: await fontFor('Signing certificate') });
        y = 700;
      }
      if (line) page.drawText(line, { x: 54, y, size: 10, font });
      y -= 16;
    }
  }
}

function validSigningField(field: PdfSigningField, total: number): boolean {
  const { x, y, width, height, page, blank } = field;
  const size = blank?.fontSize ?? 1;
  return [x, y, width, height, size].every(Number.isFinite) && size > 0 && Number.isSafeInteger(page)
    && page >= 1 && page <= total && Math.min(x, y) >= 0 && Math.min(width, height) > 0
    && Math.max(x + width, y + height) <= 1.000001;
}

function requireSigningFields(input: PdfSignInput, pages: number): void {
  if (!input.fields.some(field => field.value?.kind === 'mark')) {
    throw new FileProcessingError({ code: 'denied', message: 'Apply a signature or initials before finishing.' });
  }
  if (input.fields.some(field => field.required && !field.value)) {
    throw new FileProcessingError({ code: 'denied', message: 'Complete all required PDF signing fields.' });
  }
  if (input.fields.some(field => !validSigningField(field, pages))) {
    throw new FileProcessingError({ code: 'denied', message: 'A signing field falls outside its PDF page.' });
  }
}

function* signingInputs(input: PdfSignInput): Iterable<string | Uint8Array> {
  yield input.bytes;
  yield JSON.stringify(input.fields);
  yield JSON.stringify(input.certificate);
  if (input.appearanceFont) yield input.appearanceFont;
  yield* Object.values(input.signatureFonts ?? {});
  for (const appearance of Object.values(input.appearances)) {
    yield appearance.name;
    if (appearance.kind === 'type') yield appearance.initials;
    else {
      yield appearance.signature.png;
      yield appearance.initials.png;
    }
  }
}

/** Compose a visual signing copy with an optional audit section supplied by the caller. */
export async function signPdfCopy(input: PdfSignInput, { limits = {}, ...options }: SignOptions = {}): Promise<WrittenFile> {
  const budget = writeBudget(limits);
  checkInputs({ inputs: signingInputs(input), budget });
  return writeBounded({ mime, format: 'signed PDF copy', budget, encode: async () => {
    const pdf = await loadEditablePdf(input.bytes);
    requireWithin({ count: pdf.getPageCount(), max: budget.maxPages, message: 'The PDF contains too many pages to sign.' });
    requireWithin({ count: input.fields.length, max: budget.maxBlocks, message: 'The PDF contains too many signing fields.' });
    requireSigningFields(input, pdf.getPageCount());
    omitEmptySignatureWidgets(pdf);
    await flattenForm(pdf, input.appearanceFont);
    const fontFor = signingFonts(pdf, input);
    for (const field of input.fields) {
      options.signal?.throwIfAborted();
      await applySigningField(pdf, field, input, fontFor);
    }
    if (input.includeCertificate) await appendSigningAudit(pdf, input, fontFor, budget.maxPages);
    return savePdf({ pdf, emptyMessage: 'The signed copy must contain at least one page.' });
  } }, options);
}

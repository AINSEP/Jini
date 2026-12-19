import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { EncryptedPDFError, PDFBool, PDFDict, PDFDocument, PDFDropdown, PDFForm, PDFName, PDFOptionList, PDFTextField, StandardFonts, degrees, rgb, type PDFField, type PDFFont, type PDFObject, type PDFPage } from 'pdf-lib';
import { FileProcessingError, type FileExporter, type FileOperationOptions, type FileWriteLimits, type WrittenFile } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';
import { checkInputs, writeBounded, writeBudget, type EmbeddedImage } from './limits.js';

export interface PdfText {
  readonly text: string;
  readonly x: number;
  /** Baseline in points from the bottom edge. */
  readonly y: number;
  readonly size?: number;
  readonly maxWidth?: number;
  readonly color?: string;
}

type PdfFrame = { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
export type PdfGraphic = ({ readonly kind: 'text' } & PdfText)
  | ({ readonly kind: 'image' } & PdfFrame & EmbeddedImage)
  | ({ readonly kind: 'rectangle'; readonly color: string } & PdfFrame);

export interface PdfPage {
  readonly width: number;
  readonly height: number;
  readonly image?: EmbeddedImage;
  readonly text?: readonly PdfText[];
  readonly background?: string;
  /** Graphics in back-to-front order, in points from the bottom-left corner. */
  readonly graphics?: readonly PdfGraphic[];
}

export interface PdfExportDocument {
  readonly pages: readonly PdfPage[];
  readonly title?: string;
  /** Optional TrueType or OpenType font for scripts outside the default font. */
  readonly font?: Uint8Array;
}

import { changeFormValues, describeField, type PdfFormValue } from './pdf-form-fields.js';

export type { PdfFormValue } from './pdf-form-fields.js';

const mime = 'application/pdf';

function savePdf({ pdf, emptyMessage }: { pdf: PDFDocument; emptyMessage: string }): Promise<Uint8Array> {
  if (pdf.getPageCount() === 0) throw new FileProcessingError({ code: 'denied', message: emptyMessage });
  return pdf.save({ addDefaultPage: false, updateFieldAppearances: false });
}

function pdfColor(value: string) {
  if (!/^#?[\da-f]{6}$/iu.test(value)) {
    throw new FileProcessingError({ code: 'denied', message: 'PDF colors must use six hexadecimal digits.' });
  }
  const number = Number.parseInt(value.replace(/^#/u, ''), 16);
  return rgb((number >> 16) / 255, ((number >> 8) & 255) / 255, (number & 255) / 255);
}

async function embedTextFont(pdf: PDFDocument, bytes?: Uint8Array): Promise<PDFFont> {
  try {
    const { default: fontkit } = await import('@pdf-lib/fontkit');
    const require = createRequire(import.meta.url);
    const fontBytes = bytes ?? await readFile(require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf'));
    pdf.registerFontkit(fontkit);
    return await pdf.embedFont(fontBytes, { subset: true });
  } catch (cause) {
    throw new FileProcessingError({ code: 'denied', message: 'The PDF text font could not be embedded.', cause });
  }
}

function splitLongWord(word: string, width: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const char of word) {
    if (current && measure(current + char) > width) {
      lines.push(current);
      current = '';
    }
    current += char;
  }
  return [...lines, current];
}

function wrapLine(line: string, width: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const word of line.split(/(\s+)/u)) {
    if (measure(current + word) <= width) {
      current += word;
      continue;
    }
    // Split overlong tokens at Unicode code point boundaries.
    if (current.trimEnd()) lines.push(current.trimEnd());
    const pieces = splitLongWord(word.trimStart(), width, measure);
    current = pieces.pop() ?? '';
    lines.push(...pieces);
  }
  lines.push(current);
  return lines;
}

function requireTextCoverage(text: string, codes: ReadonlySet<number>): void {
  for (const char of text.replace(/[\r\n]/gu, '')) {
    if (!codes.has(char.codePointAt(0)!)) {
      throw new FileProcessingError({ code: 'denied', message: `The PDF font does not cover U+${char.codePointAt(0)!.toString(16).toUpperCase()}.` });
    }
  }
}

function drawText(page: PDFPage, block: PdfText, font: PDFFont, codes: ReadonlySet<number>): void {
  const { text, x, y, size = 11, maxWidth = page.getWidth() - x, color = '000000' } = block;
  if (![x, y, size, maxWidth].every(Number.isFinite) || size <= 0 || maxWidth <= 0) {
    throw new FileProcessingError({ code: 'denied', message: 'PDF text requires finite coordinates and positive size and width.' });
  }
  const normalized = text.replace(/\t/gu, '    ');
  requireTextCoverage(normalized, codes);
  const lines = normalized.split(/\r\n?|\n/u).flatMap(line => wrapLine(line, maxWidth, value => font.widthOfTextAtSize(value, size)));
  const fill = pdfColor(color);
  for (const [index, line] of lines.entries()) page.drawText(line, { x, y: y - index * size * 1.45, size, font, color: fill });
}

function embedImage(pdf: PDFDocument, image: EmbeddedImage) {
  return image.type === 'png' ? pdf.embedPng(image.bytes) : pdf.embedJpg(image.bytes);
}

async function drawPageImage(pdf: PDFDocument, page: PDFPage, image: EmbeddedImage): Promise<void> {
  const { width, height } = page.getSize();
  const embedded = await embedImage(pdf, image);
  const size = embedded.scaleToFit(width, height);
  page.drawImage(embedded, { ...size, x: (width - size.width) / 2, y: (height - size.height) / 2 });
}

type TextFont = { face: PDFFont; codes: ReadonlySet<number> };

function graphicFrame({ x, y, width, height }: PdfFrame): PdfFrame {
  // A negative or non-finite frame can mirror the element or corrupt the PDF operators.
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
    throw new FileProcessingError({ code: 'denied', message: 'PDF graphics require finite coordinates and positive dimensions.' });
  }
  return { x, y, width, height };
}

async function drawGraphic(pdf: PDFDocument, page: PDFPage, graphic: PdfGraphic, font?: TextFont): Promise<void> {
  switch (graphic.kind) {
    case 'text':
      // The font is prepared once only when the document contains text blocks.
      if (font) drawText(page, graphic, font.face, font.codes);
      break;
    case 'rectangle':
      page.drawRectangle({ ...graphicFrame(graphic), color: pdfColor(graphic.color) });
      break;
    case 'image':
      page.drawImage(await embedImage(pdf, graphic), graphicFrame(graphic));
      break;
  }
}

async function addPage(pdf: PDFDocument, model: PdfPage, font?: TextFont): Promise<void> {
  const { width, height, image, background } = model;
  if (![width, height].every(value => Number.isFinite(value) && value > 0 && value <= 14400)) {
    throw new FileProcessingError({ code: 'denied', message: 'PDF page dimensions must be positive and at most 14,400 points.' });
  }
  const page = pdf.addPage([width, height]);
  if (background !== undefined) page.drawRectangle({ width, height, color: pdfColor(background) });
  if (image !== undefined) await drawPageImage(pdf, page, image);
  if (font) {
    for (const block of model.text ?? []) drawText(page, block, font.face, font.codes);
  }
  for (const graphic of model.graphics ?? []) await drawGraphic(pdf, page, graphic, font);
}

function hasText(page: PdfPage): boolean {
  return Boolean(page.text?.length || page.graphics?.some(graphic => graphic.kind === 'text'));
}

async function encodePdf(document: PdfExportDocument, { signal }: FileOperationOptions): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  if (document.title !== undefined) pdf.setTitle(document.title);
  const face = document.pages.some(hasText) ? await embedTextFont(pdf, document.font) : undefined;
  const font = face ? { face, codes: new Set(face.getCharacterSet()) } : undefined;
  for (const model of document.pages) {
    signal?.throwIfAborted();
    await addPage(pdf, model, font);
  }
  return savePdf({ pdf, emptyMessage: 'The PDF must contain at least one page.' });
}

function isPageList(document: readonly PdfPage[] | PdfExportDocument): document is readonly PdfPage[] {
  return Array.isArray(document);
}

function graphicInput(graphic: PdfGraphic): string | Uint8Array {
  switch (graphic.kind) {
    case 'text': return graphic.text;
    case 'image': return graphic.bytes;
    case 'rectangle': return graphic.color;
    // JavaScript callers can supply a kind outside the TypeScript union.
    default: throw new FileProcessingError({ code: 'denied', message: 'The PDF graphic kind must be text, image, or rectangle.' });
  }
}

function* pdfInputs({ pages, title, font }: PdfExportDocument): Iterable<string | Uint8Array> {
  if (title !== undefined) yield title;
  if (font !== undefined) yield font;
  for (const page of pages) {
    if (page.image) yield page.image.bytes;
    for (const block of page.text ?? []) yield block.text;
    for (const graphic of page.graphics ?? []) yield graphicInput(graphic);
  }
}

export const pdfExporter: FileExporter<readonly PdfPage[] | PdfExportDocument> = {
  types: [mime],
  async write({ document, limits }, options = {}): Promise<WrittenFile> {
    const model = isPageList(document) ? { pages: document } : document;
    const budget = writeBudget(limits);
    requireWithin({ count: model.pages.length, max: budget.maxPages, message: 'The PDF contains too many pages.' });
    checkInputs({ inputs: pdfInputs(model), budget });
    return writeBounded({ mime, format: 'PDF', budget, encode: () => encodePdf(model, options) }, options);
  },
};

export interface PdfMergeInput {
  readonly bytes: Uint8Array;
  /** One-based page numbers in output order. */
  readonly pages?: readonly number[];
  /** Uniform scale for both content and page geometry. */
  readonly scale?: number;
  /** Exact output page dimensions in points, with independent axis scaling. */
  readonly size?: { readonly width: number; readonly height: number };
  readonly appearanceFont?: Uint8Array;
}

async function loadEditablePdf(bytes: Uint8Array): Promise<PDFDocument> {
  let pdf: PDFDocument;
  try {
    pdf = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true });
  } catch (cause) {
    // The published downlevel Error subclass loses its prototype in Node.
    if (cause instanceof Error && cause.message === new EncryptedPDFError().message) {
      throw new FileProcessingError({ code: 'denied', message: 'Encrypted PDFs cannot be edited or merged.', cause });
    }
    throw new FileProcessingError({ code: 'denied', message: 'The input PDF is malformed and could not be opened.', cause });
  }
  const permissions = pdf.catalog.lookup(PDFName.of('Perms'));
  if (permissions instanceof PDFDict && permissions.has(PDFName.of('DocMDP'))) {
    throw new FileProcessingError({ code: 'denied', message: 'A certified PDF with document modification restrictions cannot be edited or merged.' });
  }
  // Rewriting a signed PDF invalidates the signature byte ranges.
  if (pdf.context.enumerateIndirectObjects().some(([, object]) => object instanceof PDFDict
    && object.has(PDFName.of('ByteRange')) && object.has(PDFName.of('Contents')))) {
    throw new FileProcessingError({ code: 'denied', message: 'Digitally signed PDFs cannot be edited or merged.' });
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
    throw new FileProcessingError({ code: 'denied', message: 'The PDF form contains text outside the available appearance font.' });
  }
  form.updateFieldAppearances(font);
}

async function flattenForm(pdf: PDFDocument, fontBytes?: Uint8Array): Promise<void> {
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

function selectedIndices(source: PDFDocument, pages: PdfMergeInput['pages'], available: number): number[] {
  const total = source.getPageCount();
  const count = pages?.length ?? total;
  requireWithin({ count, max: available, message: 'The merged PDF would contain too many pages.' });
  if (!count) throw new FileProcessingError({ code: 'denied', message: 'Each merge input must select at least one PDF page.' });
  if (pages === undefined) return source.getPageIndices();
  if (pages.some(page => !Number.isSafeInteger(page) || page < 1 || page > total)) {
    throw new FileProcessingError({ code: 'denied', message: `Merge page numbers must be between 1 and ${total}.` });
  }
  if (new Set(pages).size !== pages.length) {
    throw new FileProcessingError({ code: 'denied', message: 'Merge page numbers must be unique within each input.' });
  }
  return pages.map(page => page - 1);
}

function scalePage(page: PDFPage, target: { width: number; height: number }): void {
  const { width, height } = target;
  if (![width, height].every(size => Number.isFinite(size) && size > 0 && size <= 14400)) {
    throw new FileProcessingError({ code: 'denied', message: 'Scaled PDF page dimensions must be positive and at most 14,400 points.' });
  }
  const xScale = width / page.getWidth();
  const yScale = height / page.getHeight();
  // A malformed source box cannot supply a usable scale for the output content.
  if (![xScale, yScale].every(scale => Number.isFinite(scale) && scale > 0)) {
    throw new FileProcessingError({ code: 'denied', message: 'Source PDF dimensions must be positive and finite.' });
  }
  // Scale every page box in the same coordinate system as the artwork.
  const scaleBox = (box: PdfFrame) => [
    box.x * xScale, box.y * yScale, box.width * xScale, box.height * yScale,
  ] as const;
  const [x, y] = scaleBox(page.getMediaBox());
  const crop = scaleBox(page.getCropBox());
  const bleed = scaleBox(page.getBleedBox());
  const trim = scaleBox(page.getTrimBox());
  const art = scaleBox(page.getArtBox());
  page.scaleContent(xScale, yScale);
  page.scaleAnnotations(xScale, yScale);
  page.setMediaBox(x, y, width, height);
  page.setCropBox(...crop);
  page.setBleedBox(...bleed);
  page.setTrimBox(...trim);
  page.setArtBox(...art);
}

function resizeMergePage(page: PDFPage, scale: number, size: PdfMergeInput['size']): void {
  // Preserve the original page dictionaries and annotations for an unscaled copy.
  if (size === undefined && scale === 1) return;
  const original = page.getSize();
  scalePage(page, size ?? { width: original.width * scale, height: original.height * scale });
}

async function appendInput(merged: PDFDocument, input: PdfMergeInput, maxPages: number): Promise<void> {
  const { scale = 1, bytes, pages, size } = input;
  // Combining both options makes the requested final page dimensions ambiguous.
  if (size !== undefined && input.scale !== undefined) {
    throw new FileProcessingError({ code: 'denied', message: 'Specify either PDF merge scale or exact page size.' });
  }
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new FileProcessingError({ code: 'denied', message: 'PDF merge scale must be a positive finite number.' });
  }
  const source = await loadEditablePdf(bytes);
  const indices = selectedIndices(source, pages, maxPages - merged.getPageCount());
  await flattenForm(source, input.appearanceFont);
  for (const page of await merged.copyPages(source, indices)) {
    resizeMergePage(page, scale, size);
    merged.addPage(page);
  }
}

type MergeSource = Uint8Array | PdfMergeInput;

async function* boundedMergeInputs(
  inputs: readonly MergeSource[] | AsyncIterable<MergeSource>,
  budget: ReturnType<typeof writeBudget>,
  title?: string,
  signal?: AbortSignal,
): AsyncIterable<PdfMergeInput> {
  let count = title === undefined ? 0 : 1;
  let bytes = Buffer.byteLength(title ?? '');
  requireWithin({ count, max: budget.maxBlocks, message: 'The document contains too many text or image blocks.' });
  requireWithin({ count: bytes, max: budget.maxInputBytes, message: 'The source content exceeds the input byte limit.' });
  for await (const input of inputs) {
    signal?.throwIfAborted();
    const source = input instanceof Uint8Array ? { bytes: input } : input;
    requireWithin({ count: ++count, max: budget.maxBlocks, message: 'The document contains too many text or image blocks.' });
    bytes += source.bytes.byteLength + (source.appearanceFont?.byteLength ?? 0);
    requireWithin({ count: bytes, max: budget.maxInputBytes, message: 'The source content exceeds the input byte limit.' });
    yield source;
    // Check before pulling the next capture from an asynchronous producer.
    signal?.throwIfAborted();
  }
}

async function encodeMerge(
  inputs: AsyncIterable<PdfMergeInput>, maxPages: number, title?: string,
): Promise<Uint8Array> {
  const merged = await PDFDocument.create();
  if (title !== undefined) merged.setTitle(title);
  for await (const input of inputs) await appendInput(merged, input, maxPages);
  return savePdf({ pdf: merged, emptyMessage: 'The merged PDF must contain at least one page.' });
}

export async function mergePdfs(
  { inputs, title }: { inputs: readonly MergeSource[] | AsyncIterable<MergeSource>; title?: string },
  { limits = {}, ...options }: FileOperationOptions & { limits?: FileWriteLimits } = {},
): Promise<WrittenFile> {
  const budget = writeBudget(limits);
  const sources = boundedMergeInputs(inputs, budget, title, options.signal);
  return writeBounded({ mime, format: 'merged PDF', budget,
    encode: () => encodeMerge(sources, budget.maxPages, title) }, options);
}


export interface TextPdfInput {
  readonly text: string;
  readonly title?: string;
  readonly font?: Uint8Array;
  readonly width?: number;
  readonly height?: number;
  readonly margins?: { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number };
  readonly fontSize?: number;
  readonly leading?: number;
}

function textFlowGeometry({
  width = 612, height = 792, fontSize = 11, leading = 16,
  margins = { top: 48, right: 48, bottom: 48, left: 48 },
}: TextPdfInput) {
  const { top, right, bottom, left } = margins;
  const availableWidth = width - left - right;
  const firstBaseline = height - top;
  // The first baseline and the full line width must fit inside the requested margins.
  if (![top, right, bottom, left].every(value => Number.isFinite(value) && value >= 0)
    || ![width, height].every(value => Number.isFinite(value) && value > 0 && value <= 14400)
    || ![leading, fontSize].every(value => Number.isFinite(value) && value > 0)
    || availableWidth <= 0 || firstBaseline < bottom) {
    throw new FileProcessingError({ code: 'denied', message: 'Invalid PDF text flow dimensions, margins or leading.' });
  }
  return { width, height, fontSize, leading, availableWidth, firstBaseline, bottom, left };
}

async function encodeTextPdf(
  input: TextPdfInput, maxPages: number, signal?: AbortSignal,
): Promise<Uint8Array> {
  const { width, height, fontSize, leading, availableWidth, firstBaseline, bottom, left } = textFlowGeometry(input);
  const pdf = await PDFDocument.create();
  if (input.title !== undefined) pdf.setTitle(input.title);
  const font = await embedTextFont(pdf, input.font);
  const codes = new Set(font.getCharacterSet());
  let page = pdf.addPage([width, height]);
  let y = firstBaseline;
  for (const paragraph of input.text.split(/\r\n?|\n/u)) {
    const text = paragraph.trim().replace(/\s+/gu, ' ');
    requireTextCoverage(text, codes);
    for (const line of wrapLine(text, availableWidth, value => font.widthOfTextAtSize(value, fontSize))) {
      signal?.throwIfAborted();
      // A baseline on the bottom margin still fits. Blank lines use the same leading.
      if (y < bottom) {
        requireWithin({ count: pdf.getPageCount() + 1, max: maxPages, message: 'The flowed PDF contains too many pages.' });
        page = pdf.addPage([width, height]);
        y = firstBaseline;
      }
      if (line) page.drawText(line, { x: left, y, size: fontSize, font });
      y -= leading;
    }
  }
  return savePdf({ pdf, emptyMessage: 'The flowed PDF must contain at least one page.' });
}

export async function createTextPdf(
  input: TextPdfInput,
  { limits = {}, ...options }: FileOperationOptions & { limits?: FileWriteLimits } = {},
): Promise<WrittenFile> {
  const budget = writeBudget(limits);
  checkInputs({ inputs: [input.text, ...[input.title, input.font].filter(value => value !== undefined)], budget });
  return writeBounded({ mime, format: 'text PDF', budget,
    encode: () => encodeTextPdf(input, budget.maxPages, options.signal) }, options);
}


export type PdfPageChange =
  | { readonly kind: 'rotate'; readonly pages: readonly number[]; readonly degrees: number }
  | { readonly kind: 'reorder' | 'delete'; readonly pages: readonly number[] }
  | { readonly kind: 'image'; readonly page: number; readonly image: EmbeddedImage & PdfFrame };

function reorderPages(pdf: PDFDocument, order: readonly number[]): void {
  const pages = pdf.getPages();
  // When a leaf moves to the root, the original parent may no longer supply inherited attributes.
  for (const { node } of pages) {
    for (const name of ['Resources', 'MediaBox', 'CropBox', 'Rotate']) {
      const key = PDFName.of(name);
      const value = node.getInheritableAttribute(key);
      if (value) node.set(key, value);
    }
  }
  for (let index = pages.length - 1; index >= 0; index--) pdf.removePage(index);
  for (const index of order) pdf.addPage(pages[index]!);
}

function prunePageWidgets(pdf: PDFDocument, deleted: readonly PDFPage[]): void {
  const acro = pdf.catalog.getAcroForm();
  if (!acro) return;
  const pageRefs = new Set(deleted.map(page => page.ref));
  const annotations = new Set(deleted.flatMap(page => page.node.Annots()?.asArray() ?? []));
  for (const { acroField } of PDFForm.of(acro, pdf).getFields()) {
    const widgets = acroField.getWidgets();
    const removed = widgets.flatMap((widget, index) => {
      // Some widgets omit /P. Their page still owns them through its annotation array.
      const page = widget.P();
      const ref = pdf.context.getObjectRef(widget.dict);
      return (page && pageRefs.has(page)) || (ref && annotations.has(ref)) || annotations.has(widget.dict) ? [index] : [];
    });
    if (!removed.length) continue;
    // Unlink the field only when none of its widgets survive.
    if (removed.length === widgets.length) acro.removeField(acroField);
    else for (const index of removed.reverse()) acroField.removeWidget(index);
  }
}

function rotatePages(pdf: PDFDocument, indices: readonly number[], angle: number): void {
  if (![90, 180, 270, -90, -180, -270].includes(angle)) {
    throw new FileProcessingError({ code: 'denied', message: 'Use a quarter-turn rotation increment.' });
  }
  for (const index of indices) {
    const page = pdf.getPage(index);
    page.setRotation(degrees((page.getRotation().angle + angle + 360) % 360));
  }
}

async function applyPageChange(pdf: PDFDocument, change: PdfPageChange): Promise<void> {
  const count = pdf.getPageCount();
  const indices = selectedIndices(pdf, change.kind === 'image' ? [change.page] : change.pages, count);
  switch (change.kind) {
    case 'image': {
      const frame = graphicFrame(change.image);
      const image = await embedImage(pdf, change.image);
      pdf.getPage(indices[0]!).drawImage(image, frame);
      return;
    }
    case 'rotate':
      rotatePages(pdf, indices, change.degrees);
      return;
    case 'reorder':
      if (indices.length !== count) throw new FileProcessingError({ code: 'denied', message: 'Include every page when reordering.' });
      reorderPages(pdf, indices);
      return;
    case 'delete':
      if (indices.length === count) throw new FileProcessingError({ code: 'denied', message: 'Keep at least one PDF page.' });
      prunePageWidgets(pdf, indices.map(index => pdf.getPage(index)));
      for (const index of indices.sort((left, right) => right - left)) pdf.removePage(index);
  }
}

export async function editPdfPages(
  { bytes, change }: { bytes: Uint8Array; change: PdfPageChange },
  { limits = {}, ...options }: FileOperationOptions & { limits?: FileWriteLimits } = {},
): Promise<WrittenFile> {
  const budget = writeBudget(limits);
  checkInputs({ inputs: change.kind === 'image' ? [bytes, change.image.bytes] : [bytes], budget });
  return writeBounded({ mime, format: 'edited PDF', budget, encode: async () => {
    const pdf = await loadEditablePdf(bytes);
    requireWithin({ count: pdf.getPageCount(), max: budget.maxPages, message: 'The PDF contains too many pages to edit.' });
    const acro = pdf.catalog.getAcroForm();
    if (acro) prepareAcroForm(pdf, PDFForm.of(acro, pdf));
    options.signal?.throwIfAborted();
    await applyPageChange(pdf, change);
    return savePdf({ pdf, emptyMessage: 'The edited PDF must contain at least one page.' });
  } }, options);
}


function hasAcroFormFallback(pdf: PDFDocument, form: PDFForm): boolean {
  if (pdf.catalog.lookup(PDFName.of('NeedsRendering')) === PDFBool.True) return false;
  const widgets = fieldWidgets(pdf, form);
  return pdf.getPages().some(page => page.node.Annots()?.asArray().some(annotation => widgets.has(annotation)));
}

function prepareAcroForm(pdf: PDFDocument, form: PDFForm): void {
  if (!form.hasXFA()) return;
  // The editable fallback needs live widgets and must be the active rendering representation.
  if (!hasAcroFormFallback(pdf, form)) {
    throw new FileProcessingError({ code: 'denied', message: 'XFA PDF forms without AcroForm fallback cannot be edited.' });
  }
  form.deleteXFA();
}

type PdfEditOptions = FileOperationOptions & { limits?: FileWriteLimits };
type PdfFormInput = { bytes: Uint8Array; appearanceFont?: Uint8Array };

export async function inspectPdfForm({ bytes }: { bytes: Uint8Array }, options: PdfEditOptions = {}) {
  const budget = writeBudget(options.limits ?? {});
  checkInputs({ inputs: [bytes], budget });
  options.signal?.throwIfAborted();
  const pdf = await loadEditablePdf(bytes);
  const pageCount = pdf.getPageCount();
  requireWithin({ count: pageCount, max: budget.maxPages, message: 'The PDF contains too many pages to inspect.' });
  const acro = pdf.catalog.getAcroForm();
  const form = acro ? PDFForm.of(acro, pdf) : undefined;
  const xfa = form?.hasXFA() ?? false;
  return {
    pageCount, xfa, acroFormFallback: !!form && xfa && hasAcroFormFallback(pdf, form),
    fields: form?.getFields().map(describeField) ?? [],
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

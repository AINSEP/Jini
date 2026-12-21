import { findSignatureWidgets, removeBlankSignatureWidgets, renderSignedCopy } from './pdf-lib-signing.js';
import type { PdfSignatureFont } from '../signing.js';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, PDFName, StandardFonts, degrees, type PDFFont, type PDFForm, type PDFObject, type PDFPage } from 'pdf-lib';
import { unsupported, type PdfBytes, type PdfEditPort, type PdfFailure, type PdfFillInput,
  type PdfImageInput, type PdfPageInput, type PdfResult, type PdfSplitInput } from '../index.js';
import { allPages, invalid, pageSelection, validRange } from './pages.js';
import { appearanceText, setField, writeChoiceExports, type ChoiceWrite } from './pdf-lib-fields.js';
import { documentForm, inspectStructure, loadPdf, prepareEditableCopy, protection } from './pdf-lib-load.js';

type FontLoader = () => Promise<Uint8Array>;
type Edit<T> = (input: { doc: PDFDocument }) => Promise<PdfResult<T>>;

function ok<T>({ value }: { value: T }): PdfResult<T> {
  return { kind: 'ok', value };
}

async function withEdit<T>({ input, edit }: { input: PdfBytes; edit: Edit<T> }): Promise<PdfResult<T>> {
  const opened = await loadPdf(input);
  if (opened.kind !== 'ok') return opened;
  const doc = opened.value;
  try {
    const { signed, xfa, acroFormFallback } = protection({ doc });
    if (signed) return unsupported({ reason: 'signed' });
    if (xfa && !acroFormFallback) return unsupported({ reason: 'xfa' });
    prepareEditableCopy({ doc, acroFormFallback });
    return await edit({ doc });
  } catch {
    return unsupported({ reason: 'malformed' });
  }
}

async function save({ doc }: { doc: PDFDocument }) {
  return ok({ value: await doc.save({ updateFieldAppearances: false }) });
}

function coversText({ font, strings }: { font: PDFFont; strings: readonly string[] }) {
  const codes = new Set(font.getCharacterSet());
  return strings.every((value) => Array.from(value.replace(/[\r\n\t]/gu, '')).every((char) => codes.has(char.codePointAt(0)!)));
}

async function appearances({ doc, form, loadFont }: {
  doc: PDFDocument; form: NonNullable<ReturnType<typeof documentForm>>; loadFont?: FontLoader | undefined;
}): Promise<PdfFailure | undefined> {
  const fields = form.getFields().filter((field) => field.needsAppearancesUpdate());
  if (!fields.length) return;
  const strings = fields.flatMap((field) => appearanceText({ field }));
  let font = await doc.embedFont(StandardFonts.Helvetica);
  if (!coversText({ font, strings })) {
    if (!loadFont) return unsupported({ reason: 'unsupported-glyph' });
    doc.registerFontkit(fontkit);
    font = await doc.embedFont(await loadFont(), { subset: true });
    if (!coversText({ font, strings })) return unsupported({ reason: 'unsupported-glyph' });
  }
  form.updateFieldAppearances(font);
}

async function flattenForm({ doc, loadFont }: { doc: PDFDocument; loadFont?: FontLoader | undefined }) {
  const form = documentForm({ doc });
  if (!form) return;
  const failure = await appearances({ doc, form, loadFont });
  if (failure) return failure;
  flattenAppearances({ doc, form });
}

function fieldWidgets(doc: PDFDocument, form: PDFForm) {
  const widgets = new Set<PDFObject>();
  for (const field of form.getFields()) {
    for (const { dict } of field.acroField.getWidgets()) {
      widgets.add(dict);
      const ref = doc.context.getObjectRef(dict);
      if (ref) widgets.add(ref);
    }
  }
  return widgets;
}

function removeWidgetAnnotations(page: PDFPage, widgets: Set<PDFObject>) {
  const annotations = page.node.Annots();
  if (!annotations) return;
  for (let index = annotations.size() - 1; index >= 0; index--) {
    if (widgets.has(annotations.get(index))) annotations.remove(index);
  }
}

function flattenAppearances({ doc, form }: { doc: PDFDocument; form: PDFForm }) {
  const widgets = fieldWidgets(doc, form);
  form.flatten({ updateFieldAppearances: false });
  // pdf-lib removes the fields but can leave their separate widget references on the pages.
  for (const page of doc.getPages()) removeWidgetAnnotations(page, widgets);
}

function applyValues({ form, values }: { form: NonNullable<ReturnType<typeof documentForm>>; values: PdfFillInput['values'] }): PdfResult<ChoiceWrite[]> {
  const choices: ChoiceWrite[] = [];
  const byName = new Map(form.getFields().map((field) => [field.getName(), field]));
  for (const [name, value] of Object.entries(values)) {
    const field = byName.get(name);
    if (!field) return invalid({ message: `Unknown form field "${name}".` });
    const result = setField({ field, value });
    if (result && 'kind' in result) return result;
    if (result) choices.push(result);
  }
  return ok({ value: choices });
}

async function fill({ input, loadFont }: { input: PdfFillInput; loadFont?: FontLoader | undefined }) {
  return withEdit({ input, edit: async ({ doc }) => {
    const form = documentForm({ doc });
    if (!form?.getFields().length) return unsupported({ reason: 'unsupported-field' });
    const changes = applyValues({ form, values: input.values });
    if (changes.kind !== 'ok') return changes;
    const failure = await appearances({ doc, form, loadFont });
    if (failure) return failure;
    for (const choice of changes.value) writeChoiceExports(choice);
    if (input.flatten) flattenAppearances({ doc, form });
    return save({ doc });
  } });
}

async function appendPages({ destination, source, pages }: { destination: PDFDocument; source: PDFDocument; pages: readonly number[] }) {
  const copied = await destination.copyPages(source, pages.map((page) => page - 1));
  for (const page of copied) destination.addPage(page);
}

async function merge({ files, loadFont }: { files: readonly PdfBytes[]; loadFont?: FontLoader | undefined }): Promise<PdfResult<Uint8Array>> {
  if (!files.length) return invalid({ message: 'Select one or more PDFs to merge.' });
  const destination = await PDFDocument.create({ updateMetadata: false });
  for (const input of files) {
    const result = await withEdit({ input, edit: async ({ doc }) => {
      const failure = await flattenForm({ doc, loadFont });
      if (failure) return failure;
      await appendPages({ destination, source: doc, pages: allPages({ pageCount: doc.getPageCount() }) });
      return ok({ value: undefined });
    } });
    if (result.kind !== 'ok') return result;
  }
  return save({ doc: destination });
}

async function split({ input, loadFont }: { input: PdfSplitInput; loadFont?: FontLoader | undefined }) {
  return withEdit({ input, edit: async ({ doc }) => {
    const { ranges } = input;
    if (!ranges.length || ranges.some((range) => !validRange({ range, pageCount: doc.getPageCount() }))) {
      return invalid({ message: 'Select one or more valid inclusive page ranges.' });
    }
    const failure = await flattenForm({ doc, loadFont });
    if (failure) return failure;
    const outputs: Uint8Array[] = [];
    for (const { start, end } of ranges) {
      const destination = await PDFDocument.create({ updateMetadata: false });
      const pages = Array.from({ length: end - start + 1 }, (_, index) => start + index);
      await appendPages({ destination, source: doc, pages });
      outputs.push(await destination.save({ updateFieldAppearances: false }));
    }
    return ok({ value: outputs });
  } });
}

async function addImage(input: PdfImageInput) {
  return withEdit({ input, edit: async ({ doc }) => {
    const { page, x, y, width, height, format } = input;
    const invalidPage = pageSelection({ pages: [page], pageCount: doc.getPageCount() });
    if (invalidPage) return invalidPage;
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
      return invalid({ message: 'The image needs finite coordinates and positive dimensions.' });
    }
    if (format !== 'png' && format !== 'jpeg') return invalid({ message: 'Use a PNG or JPEG image.' });
    const bytes = new Uint8Array(input.image);
    try {
      const image = format === 'png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
      doc.getPage(page - 1).drawImage(image, { x, y, width, height });
      await image.embed();
    } catch {
      return invalid({ message: 'The supplied image does not match its format or cannot be decoded.' });
    }
    return save({ doc });
  } });
}

function reorder({ doc, pages }: { doc: PDFDocument; pages: readonly number[] }) {
  const originals = doc.getPages();
  if (pages.length !== originals.length) return invalid({ message: 'Include every page once when reordering.' });
  for (const page of originals) {
    for (const name of ['Resources', 'MediaBox', 'CropBox', 'Rotate'].map(PDFName.of)) {
      const value = page.node.getInheritableAttribute(name);
      if (value) page.node.set(name, value);
    }
  }
  for (let index = originals.length - 1; index >= 0; index--) doc.removePage(index);
  for (const page of pages) doc.addPage(originals[page - 1]!);
}

function detachDeletedWidgets({ doc, pages }: { doc: PDFDocument; pages: readonly number[] }) {
  const acro = doc.catalog.getAcroForm();
  if (!acro) return;
  const deleted = pages.map((index) => doc.getPage(index - 1));
  const pageRefs = new Set(deleted.map(({ ref }) => ref));
  const annots = new Set(deleted.flatMap(({ node }) => node.Annots()?.asArray() ?? []));
  for (const field of documentForm({ doc })?.getFields() ?? []) {
    const { acroField } = field;
    const widgets = acroField.getWidgets();
    const removed = widgets.flatMap((widget, index) => {
      const page = widget.P();
      const ref = doc.context.getObjectRef(widget.dict);
      return (page && pageRefs.has(page)) || (ref && annots.has(ref)) || annots.has(widget.dict) ? [index] : [];
    });
    if (removed.length && removed.length === widgets.length) acro.removeField(acroField);
    else for (const index of removed.reverse()) acroField.removeWidget(index);
  }
}

async function changePages({ input, change }: {
  input: PdfPageInput; change: (input: { doc: PDFDocument; pages: readonly number[] }) => PdfFailure | void;
}) {
  return withEdit({ input, edit: async ({ doc }) => {
    const { pages } = input;
    const failure = pageSelection({ pages, pageCount: doc.getPageCount() }) ?? change({ doc, pages });
    return failure ?? save({ doc });
  } });
}

export function createPdfLibEdits({ loadFont, loadSignatureFont }: {
  loadFont?: FontLoader | undefined; loadSignatureFont?: (font: PdfSignatureFont) => Promise<Uint8Array>;
}): PdfEditPort {
  return {
    inspectStructure,
    signatureWidgets: (input) => withEdit({ input, edit: async ({ doc }) => ok({ value: findSignatureWidgets(doc) }) }),
    signCopy: (input) => withEdit({ input, edit: async ({ doc }) => {
      removeBlankSignatureWidgets(doc);
      const failure = await flattenForm({ doc, loadFont });
      return failure ?? renderSignedCopy({ doc, input, fonts: { loadFont, loadSignatureFont } });
    } }),
    fillForm: (input) => fill({ input, loadFont }),
    merge: ({ files }) => merge({ files, loadFont }),
    split: (input) => split({ input, loadFont }),
    addImage,
    rotate: (input) => changePages({ input, change: ({ doc, pages }) => {
      const increment = input.degrees;
      if (![90, 180, 270, -90, -180, -270].includes(increment)) return invalid({ message: 'Use a quarter-turn increment.' });
      for (const page of pages) {
        const selected = doc.getPage(page - 1);
        selected.setRotation(degrees((selected.getRotation().angle + increment + 360) % 360));
      }
    } }),
    reorder: (input) => changePages({ input, change: reorder }),
    deletePages: (input) => changePages({ input, change: ({ doc, pages }) => {
      if (pages.length === doc.getPageCount()) return invalid({ message: 'Keep at least one page.' });
      detachDeletedWidgets({ doc, pages });
      for (const page of [...pages].sort((a, b) => b - a)) doc.removePage(page - 1);
    } }),
  };
}

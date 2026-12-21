import {
  PDFName, PDFSignature, PDFRef, StandardFonts, popGraphicsState, pushGraphicsState, rgb, rotateDegrees, translate,
  type PDFDocument, type PDFFont, type PDFPage, type PDFObject, type PDFWidgetAnnotation,
} from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { pdfSigningLabels, type PdfSignatureAppearance, type PdfSignatureFont, type PdfSigningField, type PdfSigningSuggestion, type PdfSignInput } from '../signing.js';
import { documentForm } from './pdf-lib-load.js';
import { pageGeometry, signingRect } from './signing-geometry.js';
import { invalid } from './pages.js';

class SigningAppearanceInputError extends Error {}

type Fonts = {
  loadFont?: (() => Promise<Uint8Array>) | undefined;
  loadSignatureFont?: ((font: PdfSignatureFont) => Promise<Uint8Array>) | undefined;
};

function signatureWidgets(doc: PDFDocument) {
  return documentForm({ doc })?.getFields().filter((field) => field instanceof PDFSignature) ?? [];
}

function annotationPages(doc: PDFDocument) {
  const pages = new Map(doc.getPages().map((page, i) => [page.ref, { page, number: i + 1 }]));
  const annotations = new Map(doc.getPages().flatMap((page) => (page.node.Annots()?.asArray() ?? [])
    .map((annotation) => [doc.context.lookup(annotation), pages.get(page.ref)!] as const)));
  return { pages, annotations };
}

function widgetPosition(widget: PDFWidgetAnnotation, { pages, annotations }: ReturnType<typeof annotationPages>) {
  const reference = widget.P();
  const target = (reference && pages.get(reference)) ?? annotations.get(widget.dict);
  if (!target) return;
  const { x, y, width, height } = widget.getRectangle();
  const { toScreen } = pageGeometry(target.page);
  const rect = signingRect({ first: toScreen(x, y), second: toScreen(x + width, y + height) });
  if (rect) return { ...rect, page: target.number };
}

export function findSignatureWidgets(doc: PDFDocument): PdfSigningSuggestion[] {
  const index = annotationPages(doc);
  const found: PdfSigningSuggestion[] = [];
  for (const field of signatureWidgets(doc)) {
    for (const widget of field.acroField.getWidgets()) {
      const rect = widgetPosition(widget, index);
      if (rect) found.push({ ...rect, kind: 'signature', label: field.getName().slice(0, 120), source: 'widget' });
      if (found.length === 200) return found;
    }
  }
  return found;
}

function removeWidgetAnnotations(doc: PDFDocument, widgets: ReadonlySet<PDFObject>) {
  for (const page of doc.getPages()) {
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = annots.size() - 1; i >= 0; i--) {
      const annotation = annots.lookup(i);
      if (annotation && widgets.has(annotation)) annots.remove(i);
    }
  }
}

export function removeBlankSignatureWidgets(doc: PDFDocument) {
  for (const field of signatureWidgets(doc)) {
    const widgets = field.acroField.getWidgets();
    const blank = widgets.filter((widget) => !(widget.AP()?.get(PDFName.of('N')) instanceof PDFRef));
    if (!blank.length) continue;
    removeWidgetAnnotations(doc, new Set<PDFObject>(blank.map(({ dict }) => dict)));
    const form = doc.catalog.getAcroForm();
    if (blank.length === widgets.length) form?.removeField(field.acroField);
    else for (const widget of [...blank].reverse()) field.acroField.removeWidget(widgets.indexOf(widget));
  }
  doc.catalog.getAcroForm()?.dict.delete(PDFName.of('SigFlags'));
}

function signingFonts(doc: PDFDocument, loaders: Fonts) {
  const embedded = new Map<string, Promise<PDFFont>>();
  const characters = new Map<PDFFont, Set<number>>();
  doc.registerFontkit(fontkit);
  const embed = (key: string, load: () => Promise<PDFFont>) => {
    const existing = embedded.get(key);
    if (existing) return existing;
    const font = load();
    embedded.set(key, font);
    return font;
  };
  return async (text: string, style?: PdfSignatureFont) => {
    // Fontkit's subsets can omit shaped glyphs in script fonts such as Allura.
    const preferred = style && loaders.loadSignatureFont
      ? await embed(style, async () => doc.embedFont(await loaders.loadSignatureFont!(style), { subset: false }))
      : await embed('standard', () => doc.embedFont(StandardFonts.Helvetica));
    if (!characters.has(preferred)) characters.set(preferred, new Set(preferred.getCharacterSet()));
    if ([...text].every((char) => characters.get(preferred)!.has(char.codePointAt(0)!))) return preferred;
    if (!loaders.loadFont) return preferred;
    const fallback = await embed('unicode', async () => doc.embedFont(await loaders.loadFont!(), { subset: true }));
    if (!characters.has(fallback)) characters.set(fallback, new Set(fallback.getCharacterSet()));
    if ([...text].every((char) => characters.get(fallback)!.has(char.codePointAt(0)!))) return fallback;
    throw new SigningAppearanceInputError('The text contains characters unavailable in the bundled PDF fonts. Use supported characters for that field.');
  };
}

type Drawing = {
  page: PDFPage;
  width: number;
  height: number;
  fontFor: ReturnType<typeof signingFonts>;
  imageFor: (png: string) => ReturnType<PDFDocument['embedPng']>;
};

async function drawText({ drawing, text, style, blankSize }: { drawing: Drawing; text: string; style?: PdfSignatureFont; blankSize?: number | undefined }) {
  const { page, width, height } = drawing;
  const font = await drawing.fontFor(text, style);
  if (blankSize !== undefined) {
    const size = Math.min(blankSize, width / (font.widthOfTextAtSize(text, 1) || 1));
    page.drawText(text, { x: 0, y: 1.5, size, font });
    return;
  }
  const inset = Math.min(3, width / 12, height / 12);
  const size = Math.min((height - inset * 2) / font.heightAtSize(1),
    (width - inset * 2) / (font.widthOfTextAtSize(text, 1) || 1), style ? 48 : 18);
  const ascent = font.heightAtSize(size, { descender: false });
  const fullHeight = font.heightAtSize(size);
  page.drawText(text, { x: inset, y: (height - fullHeight) / 2 + fullHeight - ascent, size, font });
}

async function drawMark({ field, appearance, drawing }: { field: PdfSigningField; appearance: PdfSignatureAppearance; drawing: Drawing }) {
  const initials = field.kind === 'initials';
  if (appearance.kind === 'type') return drawText({ drawing, text: initials ? appearance.initials : appearance.name, style: appearance.font });
  const image = await drawing.imageFor((initials ? appearance.initials : appearance.signature).png);
  const scale = Math.min(drawing.width / image.width, drawing.height / image.height) * 0.96;
  const width = image.width * scale;
  const height = image.height * scale;
  drawing.page.drawImage(image, { x: (drawing.width - width) / 2, y: (drawing.height - height) / 2, width, height });
}

async function drawField({ field, drawing, appearances }: { field: PdfSigningField; drawing: Drawing; appearances: PdfSignInput['appearances'] }) {
  const { value } = field;
  if (!value) return;
  const { page, width, height } = drawing;
  if (value.kind === 'mark') {
    const appearance = appearances[value.appearanceId];
    if (!appearance) throw new SigningAppearanceInputError('A signing appearance is missing. Clear that mark and adopt a signature again.');
    return drawMark({ field, appearance, drawing });
  }
  if (value.kind === 'text') return drawText({ drawing, text: value.text, blankSize: field.blank?.fontSize });
  if (!value.checked) return;
  const size = Math.min(width, height);
  const middle = { x: size * 0.42, y: height / 2 - size * 0.20 };
  page.drawLine({ start: { x: size * 0.17, y: height / 2 }, end: middle, thickness: size / 12 });
  page.drawLine({ start: middle, end: { x: size * 0.83, y: height / 2 + size * 0.27 }, thickness: size / 12 });
}

function certificateLines({ sourceHash, finalizedAt, id, fields }: PdfSignInput['certificate'] & { fields: PdfSignInput['fields'] }) {
  return [
    'Electronic signatures and field completion',
    'Record ID  ' + id,
    'Finalized (UTC)  ' + finalizedAt,
    'Original PDF SHA-256  ' + sourceHash,
    '',
    ...fields.flatMap((field) => [
      `Page ${field.page} | ${pdfSigningLabels[field.kind]} | ${field.required ? 'Required' : 'Optional'}`,
      `Signer: ${field.signer} | ${field.value ? 'Applied ' + field.value.at : 'Unfilled'}`,
      '',
    ]),
  ];
}

function wrap(text: string, font: PDFFont) {
  const lines: string[] = [];
  let line = '';
  for (const char of text) {
    if (font.widthOfTextAtSize(line + char, 10) > 504) { lines.push(line); line = ''; }
    line += char;
  }
  return [...lines, line];
}

async function appendCertificate(doc: PDFDocument, input: PdfSignInput, fontFor: Drawing['fontFor']) {
  let page: PDFPage;
  let y = 0;
  for (const text of certificateLines({ ...input.certificate, fields: input.fields })) {
    const font = await fontFor(text);
    for (const line of wrap(text, font)) {
      if (y < 54) {
        page = doc.addPage([612, 792]);
        page.drawText('Signing certificate', { x: 54, y: 730, size: 23, font: await fontFor('Signing certificate'), color: rgb(0.1, 0.15, 0.22) });
        y = 700;
      }
      page!.drawText(line, { x: 54, y, size: 10, font });
      y -= 16;
    }
  }
}

function insidePage(field: PdfSigningField, pageCount: number) {
  const { x, y, width, height, page } = field;
  return [x, y, width, height].every(Number.isFinite) && Number.isInteger(page) && page >= 1 && page <= pageCount
    && Math.min(x, y) >= 0 && Math.min(width, height) > 0 && Math.max(x + width, y + height) <= 1.000001;
}

function signingRenderFailure(error: unknown) {
  return invalid({ message: error instanceof SigningAppearanceInputError ? error.message
    : 'Could not render the signing fields. Check the supplied text, font coverage, and images.' });
}

export async function renderSignedCopy({ doc, input, fonts }: { doc: PDFDocument; input: PdfSignInput; fonts: Fonts }) {
  if (!input.fields.some(({ value }) => value?.kind === 'mark')) return invalid({ message: 'Apply a signature or initials before finishing.' });
  if (input.fields.some(({ required, value }) => required && !value)) return invalid({ message: 'Complete all required signing fields.' });
  if (input.fields.some((field) => !insidePage(field, doc.getPageCount()))) return invalid({ message: 'A signing field falls outside its page.' });
  try {
    const fontFor = signingFonts(doc, fonts);
    const images = new Map<string, ReturnType<Drawing['imageFor']>>();
    const imageFor: Drawing['imageFor'] = (png) => {
      const image = images.get(png) ?? doc.embedPng(Uint8Array.from(atob(png), (char) => char.charCodeAt(0)));
      images.set(png, image);
      return image;
    };
    for (const field of input.fields) {
      const page = doc.getPage(field.page - 1);
      const geometry = pageGeometry(page);
      const [x, y] = geometry.toPage(field.x, field.y + field.height);
      page.pushOperators(pushGraphicsState(), translate(x, y), rotateDegrees(geometry.angle));
      await drawField({ field, appearances: input.appearances,
        drawing: { page, fontFor, imageFor, width: field.width * geometry.width, height: field.height * geometry.height } });
      page.pushOperators(popGraphicsState());
    }
    if (input.includeCertificate) await appendCertificate(doc, input, fontFor);
    return { kind: 'ok' as const, value: await doc.save({ updateFieldAppearances: false }) };
  } catch (error) {
    return signingRenderFailure(error);
  }
}

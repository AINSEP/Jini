import { createRequire } from 'node:module';
import type htmlToPdfmake from 'html-to-pdfmake';
import type PdfPrinter from 'pdfmake';
import type { JSDOM } from 'jsdom';
import { loadEngine } from '../base/optional-engine.js';
import type { Content, TFontDictionary, TDocumentDefinitions } from 'pdfmake/interfaces.js';
import { FileProcessingError, type FileExporter, type FileOperationOptions } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';
import { writeBounded, writeBudget } from './limits.js';
import { readDejaVuFont } from './dejavu-font.js';
import { preparePagedHtml, type RichPageSetup } from './page-setup.js';
import { pdfFontKey, pdfFonts } from './font-names.js';

export type { RichPageSetup } from './page-setup.js';

export interface PdfHtmlDocument {
  readonly html: string;
  readonly title?: string;
  readonly page?: RichPageSetup;
}

const mime = 'application/pdf';
const require = createRequire(import.meta.url);
// Roboto and the standard PDF fonts have no box characters, so a checklist would print with blank ticks.
const boxFontName = 'Checkbox';
const boxCharacters = /([\u2610-\u2612])/u;
// The space above a header or footer inside its page margin.
const regionOffset = 10;
// Margins stop growing for a header or footer here, so every page keeps a few lines of body.
const minimumBody = 72;

type Margins = ReturnType<typeof preparePagedHtml>['margins'];
type RegionHeight = (text: string) => number;

function loadFonts(): TFontDictionary {
  const assets = require('pdfmake/build/vfs_fonts.js') as Record<string, string>;
  const font = (name: string) => Buffer.from(assets[`Roboto-${name}.ttf`]!, 'base64');
  const sans = { normal: font('Regular'), bold: font('Medium'), italics: font('Italic'), bolditalics: font('MediumItalic') };
  const serif = { normal: 'Times-Roman', bold: 'Times-Bold', italics: 'Times-Italic', bolditalics: 'Times-BoldItalic' };
  const mono = { normal: 'Courier', bold: 'Courier-Bold', italics: 'Courier-Oblique', bolditalics: 'Courier-BoldOblique' };
  const faces = { sans, serif, mono };
  return Object.fromEntries(Object.entries(pdfFonts).map(([name, face]) => [pdfFontKey(name), faces[face]]));
}

/** DejaVu draws the boxes. It is an optional peer: without it they are written out as [ ] and [x]. */
async function readBoxFont(): Promise<Buffer | undefined> {
  try {
    return await readDejaVuFont();
  } catch (error) {
    if ((error as { code?: unknown }).code === 'MISSING_OPTIONAL_PEER:dejavu-fonts-ttf') return undefined;
    throw error;
  }
}

function showBoxes(document: Document, fonts: TFontDictionary): void {
  const walker = document.createTreeWalker(document.body, 4 /* text nodes */);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  const box = (character: string): Node | string => {
    if (!Object.hasOwn(fonts, boxFontName)) return character === '\u2610' ? '[ ]' : '[x]';
    const span = document.createElement('span');
    span.style.fontFamily = boxFontName;
    span.textContent = character;
    return span;
  };
  for (const text of texts) {
    const parts = text.data.split(boxCharacters);
    // The split keeps each box at an odd position between the surrounding text.
    if (parts.length > 1) text.replaceWith(...parts.map((part, index) => index % 2 ? box(part) : part));
  }
}

function prepareImages(document: Document, fit: [number, number]): void {
  for (const image of Array.from(document.images)) {
    // The PDF engine reads PNG and JPEG. Preserve alt text for other raster formats.
    if (!/^data:image\/(?:png|jpeg);/u.test(image.src)) {
      image.replaceWith(image.alt);
      continue;
    }
    image.setAttribute('data-pdfmake', JSON.stringify({ fit }));
    image.removeAttribute('width');
    image.removeAttribute('height');
  }
}

type HtmlConverter = { window: JSDOM['window']; htmlToPdfmake: typeof htmlToPdfmake };

function toPdfContent(html: string, fonts: TFontDictionary, fit: [number, number], { window, htmlToPdfmake }: HtmlConverter): Content {
  const { document } = window;
  // Only bundled font names can reach the layout engine. preparePagedHtml has already written one in every style.
  document.body.innerHTML = html;
  showBoxes(document, fonts);
  prepareImages(document, fit);
  return htmlToPdfmake(document.body.innerHTML, { window: { DOMParser: window.DOMParser } }) as Content;
}

function regionText(html: string, document: Document): string {
  document.body.innerHTML = html;
  for (const line of document.querySelectorAll('br')) line.replaceWith('\n');
  return document.body.textContent ?? '';
}

function regionContent(text: string, [left, , right]: Margins): Content {
  return { text, fontSize: 8, margin: [left, regionOffset, right, 0] };
}

/** The distance from the top of the margin box to the end of a header or footer, wrapped as the layout engine wraps it. */
function measureRegion(printer: PdfPrinter, { content, width }: { content: Content; width: number }): number {
  // Whatever follows the region starts where it ends.
  const next: Content & { positions?: { top: number }[] } = { text: ' ' };
  printer.createPdfKitDocument({ content: [content, next], pageSize: { width, height: 'auto' }, pageMargins: 0 });
  return next.positions![0]!.top;
}

/** Keeps the words that fit in the room left and says that the rest did not. */
function cutRegion({ text, name, room }: { text: string; name: 'header' | 'footer'; room: number }, heightOf: RegionHeight): string {
  if (heightOf(text) <= room) return text;
  const words = text.match(/\S*\s*/gu)!;
  const shorten = (count: number) => [words.slice(0, count).join('').trimEnd(), `[Not all of this ${name} fits on the page.]`]
    .filter(Boolean).join('\n');
  let fits = 0;
  let over = words.length;
  while (over - fits > 1) {
    const middle = Math.floor((fits + over) / 2);
    if (heightOf(shorten(middle)) <= room) fits = middle;
    else over = middle;
  }
  return shorten(fits);
}

/**
 * The layout engine draws a header or footer in a box as tall as its margin and silently drops the lines that
 * do not fit. As a word processor does, start the body lower or end it higher until both fit.
 */
function fitRegions(
  { header, footer, margins: [left, top, right, bottom], height }: { header: string; footer: string; margins: Margins; height: number },
  heightOf: RegionHeight,
): { margins: Margins; header: string; footer: string } {
  const extra = (text: string, margin: number) => {
    const used = text.trim() ? heightOf(text) : 0;
    return used > margin ? used + regionOffset - margin : 0;
  };
  const wantTop = extra(header, top);
  const wantBottom = extra(footer, bottom);
  const spare = Math.max(0, height - minimumBody - top - bottom);
  // Each edge may take half of what is spare, and more when the other edge does not need its half.
  const addTop = Math.min(wantTop, Math.max(spare / 2, spare - wantBottom));
  const addBottom = Math.min(wantBottom, spare - addTop);
  return {
    margins: [left, top + addTop, right, bottom + addBottom],
    header: addTop < wantTop ? cutRegion({ text: header, name: 'header', room: top + addTop }, heightOf) : header,
    footer: addBottom < wantBottom ? cutRegion({ text: footer, name: 'footer', room: bottom + addBottom }, heightOf) : footer,
  };
}

function definition(
  { page, title, fonts, converter, printer }: {
    page: ReturnType<typeof preparePagedHtml>; title: string | undefined; fonts: TFontDictionary; converter: HtmlConverter; printer: PdfPrinter;
  },
): TDocumentDefinitions {
  const landscape = page.orientation === 'landscape';
  const width = landscape ? page.height : page.width;
  const height = landscape ? page.width : page.height;
  const regions = fitRegions(
    { header: regionText(page.header, converter.window.document), footer: regionText(page.footer, converter.window.document), margins: page.margins, height },
    text => measureRegion(printer, { content: regionContent(text, page.margins), width }),
  );
  const [left, top, right, bottom] = regions.margins;
  const fit: [number, number] = [Math.min(480, width - left - right), Math.min(500, height - top - bottom)];
  return {
    content: toPdfContent(page.body || '<p>&nbsp;</p>', fonts, fit, converter), ...(title === undefined ? {} : { info: { title } }),
    pageSize: { width: page.width, height: page.height }, pageOrientation: page.orientation, pageMargins: regions.margins,
    header: regionContent(regions.header, regions.margins), footer: regionContent(regions.footer, regions.margins),
  };
}

function prepareLayout(input: Parameters<typeof definition>[0]): TDocumentDefinitions {
  try {
    return definition(input);
  } finally {
    input.converter.window.close();
  }
}

async function encodeHtmlPdf(
  { document, budget, signal }: { document: PdfHtmlDocument; budget: ReturnType<typeof writeBudget>; signal?: AbortSignal | undefined },
): Promise<Uint8Array> {
  const page = preparePagedHtml({ document, budget, format: 'pdf' });
  const [{ default: htmlToPdfmake }, { JSDOM }, { default: Printer }] = await Promise.all([
    loadEngine(() => import('html-to-pdfmake'), 'html-to-pdfmake'),
    loadEngine(() => import('jsdom'), 'jsdom'),
    loadEngine(() => import('pdfmake'), 'pdfmake'),
  ]);
  const fonts = loadFonts();
  const boxFont = boxCharacters.test(page.body) ? await readBoxFont() : undefined;
  if (boxFont) fonts[boxFontName] = { normal: boxFont, bold: boxFont, italics: boxFont, bolditalics: boxFont };
  signal?.throwIfAborted();
  const printer = new Printer(fonts);
  // Each region replaces the body in one document-scoped window. No DOM is needed after layout.
  const { window } = new JSDOM();
  const layout = prepareLayout({ page, title: document.title, fonts, converter: { window, htmlToPdfmake }, printer });
  // Ask the renderer for one extra page to detect overflow without silently truncating the document.
  const boundedLayout = { ...layout, maxPagesNumber: budget.maxPages + 1 };
  const pdf = printer.createPdfKitDocument(boundedLayout, { bufferPages: true });
  const stop = () => pdf.destroy(new FileProcessingError({ code: 'denied', message: 'PDF writing was cancelled.' }));
  signal?.addEventListener('abort', stop, { once: true });
  try {
    requireWithin({ count: pdf.bufferedPageRange().count, max: budget.maxPages, message: 'The PDF contains too many pages.' });
    pdf.end();
    const chunks: Buffer[] = [];
    let count = 0;
    for await (const chunk of pdf as AsyncIterable<Buffer>) {
      signal?.throwIfAborted();
      count += chunk.byteLength;
      requireWithin({ count, max: budget.maxOutputBytes, message: 'The encoded PDF exceeds the output byte limit.' });
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } finally {
    signal?.removeEventListener('abort', stop);
    pdf.destroy();
  }
}

export const pdfHtmlExporter: FileExporter<PdfHtmlDocument> = {
  types: [mime],
  async write({ document, limits }, options: FileOperationOptions = {}) {
    const budget = writeBudget(limits);
    return writeBounded({ mime, format: 'PDF', budget, encode: () => encodeHtmlPdf({ document, budget, signal: options.signal }) }, options);
  },
};

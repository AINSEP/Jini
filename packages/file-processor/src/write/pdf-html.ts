import { createRequire } from 'node:module';
import type htmlToPdfmake from 'html-to-pdfmake';
import type { JSDOM } from 'jsdom';
import { loadEngine } from '../base/optional-engine.js';
import type { Content, TFontDictionary, TDocumentDefinitions } from 'pdfmake/interfaces.js';
import { FileProcessingError, type FileExporter, type FileOperationOptions } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';
import { writeBounded, writeBudget } from './limits.js';
import { readDejaVuFont } from './dejavu-font.js';
import { preparePagedHtml, type RichPageSetup } from './page-setup.js';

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

function loadFonts(): TFontDictionary {
  const assets = require('pdfmake/build/vfs_fonts.js') as Record<string, string>;
  const font = (name: string) => Buffer.from(assets[`Roboto-${name}.ttf`]!, 'base64');
  const sans = { normal: font('Regular'), bold: font('Medium'), italics: font('Italic'), bolditalics: font('MediumItalic') };
  const serif = { normal: 'Times-Roman', bold: 'Times-Bold', italics: 'Times-Italic', bolditalics: 'Times-BoldItalic' };
  const mono = { normal: 'Courier', bold: 'Courier-Bold', italics: 'Courier-Oblique', bolditalics: 'Courier-BoldOblique' };
  return { Roboto: sans, Arial: sans, Verdana: sans, Georgia: serif, 'Times New Roman': serif, 'Courier New': mono, Courier: mono };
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

type HtmlConverter = { JSDOM: typeof JSDOM; htmlToPdfmake: typeof htmlToPdfmake };

function toPdfContent(html: string, fonts: TFontDictionary, fit: [number, number], { JSDOM, htmlToPdfmake }: HtmlConverter): Content {
  const { window } = new JSDOM();
  try {
    const { document } = window;
    document.body.innerHTML = html;
    for (const element of document.querySelectorAll<HTMLElement>('[style]')) {
      const font = element.style.fontFamily.replace(/['"]/gu, '');
      // Only bundled font names can reach the layout engine.
      if (font && !Object.hasOwn(fonts, font)) element.style.fontFamily = 'Roboto';
    }
    showBoxes(document, fonts);
    prepareImages(document, fit);
    return htmlToPdfmake(document.body.innerHTML, { window: { DOMParser: window.DOMParser } }) as Content;
  } finally {
    window.close();
  }
}

function regionText(html: string, JSDOM: HtmlConverter['JSDOM']): string {
  const { window } = new JSDOM();
  try {
    window.document.body.innerHTML = html;
    for (const line of window.document.querySelectorAll('br')) line.replaceWith('\n');
    return window.document.body.textContent ?? '';
  } finally {
    window.close();
  }
}

function definition(
  { page, title, fonts, converter }: { page: ReturnType<typeof preparePagedHtml>; title: string | undefined; fonts: TFontDictionary; converter: HtmlConverter },
): TDocumentDefinitions {
  const [left, top, right, bottom] = page.margins;
  const landscape = page.orientation === 'landscape';
  const width = landscape ? page.height : page.width;
  const height = landscape ? page.width : page.height;
  const fit: [number, number] = [Math.min(480, width - left - right), Math.min(500, height - top - bottom)];
  const region = (html: string): Content => ({ text: regionText(html, converter.JSDOM), fontSize: 8, margin: [left, 10, right, 0] });
  return {
    content: toPdfContent(page.body || '<p>&nbsp;</p>', fonts, fit, converter), ...(title === undefined ? {} : { info: { title } }),
    pageSize: { width: page.width, height: page.height }, pageOrientation: page.orientation, pageMargins: page.margins,
    header: region(page.header), footer: region(page.footer),
  };
}

async function encodeHtmlPdf(
  { document, budget, signal }: { document: PdfHtmlDocument; budget: ReturnType<typeof writeBudget>; signal?: AbortSignal | undefined },
): Promise<Uint8Array> {
  const page = preparePagedHtml({ document, budget, format: 'pdf' });
  const [{ default: htmlToPdfmake }, { JSDOM }, { default: PdfPrinter }] = await Promise.all([
    loadEngine(() => import('html-to-pdfmake'), 'html-to-pdfmake'),
    loadEngine(() => import('jsdom'), 'jsdom'),
    loadEngine(() => import('pdfmake'), 'pdfmake'),
  ]);
  const fonts = loadFonts();
  const boxFont = boxCharacters.test(page.body) ? await readBoxFont() : undefined;
  if (boxFont) fonts[boxFontName] = { normal: boxFont, bold: boxFont, italics: boxFont, bolditalics: boxFont };
  signal?.throwIfAborted();
  // Ask the renderer for one extra page to detect overflow without silently truncating the document.
  const layout = { ...definition({ page, title: document.title, fonts, converter: { JSDOM, htmlToPdfmake } }), maxPagesNumber: budget.maxPages + 1 };
  const pdf = new PdfPrinter(fonts).createPdfKitDocument(layout, { bufferPages: true });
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

import { Document, HeadingLevel, ImageRun, Packer, Paragraph, Table, TableCell, TableRow } from 'docx';
import htmlToDocx from 'html-to-docx';
import JSZip from 'jszip';
import { cleanDocxHtml } from '../read/docx-html.js';
import { FileProcessingError, type FileExporter, type FileOperationOptions, type WrittenFile } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';
import { checkInputs, writeBounded, writeBudget, type EmbeddedImage, type InputBlock } from './limits.js';

export type DocxBlock =
  | { readonly kind: 'heading'; readonly text: string; readonly level?: 1 | 2 | 3 }
  | { readonly kind: 'paragraph'; readonly text: string }
  | { readonly kind: 'list'; readonly items: readonly string[] }
  | { readonly kind: 'table'; readonly rows: readonly (readonly string[])[] }
  | (EmbeddedImage & { readonly kind: 'image'; readonly width: number; readonly height: number });

export interface DocxHtmlDocument {
  readonly html: string;
  readonly title?: string;
}

const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const headings = { 1: HeadingLevel.HEADING_1, 2: HeadingLevel.HEADING_2, 3: HeadingLevel.HEADING_3 };

function* blockInputs(block: DocxBlock): Iterable<InputBlock> {
  switch (block.kind) {
    case 'heading':
    case 'paragraph': yield block.text; break;
    case 'list': yield* block.items; break;
    case 'table':
      // The row consumes work even when it has no cells.
      yield* block.rows;
      break;
    case 'image': yield block.bytes; break;
  }
}

function tableRow(values: readonly string[]): TableRow {
  return new TableRow({ children: values.map(text => new TableCell({ children: [new Paragraph({ text })] })) });
}

function components(block: DocxBlock): (Paragraph | Table)[] {
  switch (block.kind) {
    case 'heading': return [new Paragraph({ text: block.text, heading: headings[block.level ?? 1] })];
    case 'paragraph': return [new Paragraph({ text: block.text })];
    case 'list': return block.items.map(text => new Paragraph({ text, bullet: { level: 0 } }));
    case 'table': return [new Table({ rows: block.rows.map(tableRow) })];
    case 'image': return [new Paragraph({ children: [new ImageRun({
      type: block.type === 'jpeg' ? 'jpg' : 'png', data: block.bytes,
      transformation: { width: block.width, height: block.height },
    })] })];
  }
}

function* docInputs(document: readonly DocxBlock[]): Iterable<InputBlock> {
  for (const block of document) yield* blockInputs(block);
}

async function encodeDocx(
  { document }: { document: readonly DocxBlock[] }, { signal }: FileOperationOptions = {},
): Promise<Uint8Array> {
  signal?.throwIfAborted();
  const doc = new Document({ sections: [{ children: document.flatMap(components) }] });
  return Packer.toBuffer(doc);
}

function withDrawingDescription(drawing: string): string {
  // html-to-docx writes the escaped description onto pic:cNvPr. Word readers commonly use wp:docPr.
  const description = /<pic:cNvPr\b[^>]*\sdescr="([^"]*)"/u.exec(drawing)?.[1];
  if (description === undefined) return drawing;
  return drawing.replace(/<wp:docPr\b([^>]*?)\/?>/u, tag => tag.replace(/\/?>$/u, end => ` descr="${description}"${end}`));
}

async function preserveImageDescriptions(bytes: Uint8Array): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(bytes);
  const part = zip.file('word/document.xml');
  // This only examines the converter's generated XML, never XML supplied by an untrusted upload.
  if (!part) throw new FileProcessingError({ code: 'denied', message: 'The encoded Word document is missing its main part.' });
  const original = await part.async('string');
  const updated = original.replace(/<w:drawing\b[^>]*>[\s\S]*?<\/w:drawing>/gu, withDrawingDescription);
  if (updated === original) return bytes;
  zip.file('word/document.xml', updated);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

async function encodeHtmlDocx({ document, budget }: { document: DocxHtmlDocument; budget: ReturnType<typeof writeBudget> }): Promise<Uint8Array> {
  const { html, title } = document;
  requireWithin({ count: Buffer.byteLength(html) + Buffer.byteLength(title ?? ''), max: budget.maxInputBytes,
    message: 'The Word HTML source exceeds the input byte limit.' });
  // Conversion can fetch images. Allow only verified inline raster data, and strip active HTML and CSS.
  const source = cleanDocxHtml({ source: html, maxBlocks: budget.maxBlocks });
  // The converter interpolates metadata into XML, so escape literal text before passing it through.
  const metadataTitle = (title ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  const output = await htmlToDocx(source || '<p></p>', null, { title: metadataTitle });
  const bytes = Buffer.isBuffer(output) ? output : new Uint8Array(await output.arrayBuffer());
  return source.includes('<img ') ? preserveImageDescriptions(bytes) : bytes;
}

export const docxExporter: FileExporter<readonly DocxBlock[] | DocxHtmlDocument> = {
  types: [mime],
  async write({ document, limits }, options = {}): Promise<WrittenFile> {
    const budget = writeBudget(limits);
    // Rich editor fragments and existing structured blocks share the same write and abort policy.
    if ('html' in document) {
      return writeBounded({ mime, format: 'Word document', budget, encode: () => encodeHtmlDocx({ document, budget }) }, options);
    }
    requireWithin({ count: document.length, max: budget.maxBlocks, message: 'The Word document contains too many blocks.' });
    checkInputs({ inputs: docInputs(document), budget });
    return writeBounded({ mime, format: 'Word document', budget, encode: () => encodeDocx({ document }, options) }, options);
  },
};

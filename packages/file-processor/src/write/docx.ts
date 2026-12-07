import { Document, HeadingLevel, ImageRun, Packer, Paragraph, Table, TableCell, TableRow } from 'docx';
import type { FileExporter, FileOperationOptions, WrittenFile } from '../base/contracts.js';
import { requireWithin } from '../base/limits.js';
import { checkInputs, writeBounded, writeBudget, type EmbeddedImage } from './limits.js';

export type DocxBlock =
  | { readonly kind: 'heading'; readonly text: string; readonly level?: 1 | 2 | 3 }
  | { readonly kind: 'paragraph'; readonly text: string }
  | { readonly kind: 'list'; readonly items: readonly string[] }
  | { readonly kind: 'table'; readonly rows: readonly (readonly string[])[] }
  | (EmbeddedImage & { readonly kind: 'image'; readonly width: number; readonly height: number });

const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const headings = { 1: HeadingLevel.HEADING_1, 2: HeadingLevel.HEADING_2, 3: HeadingLevel.HEADING_3 };

function* blockInputs(block: DocxBlock): Iterable<string | Uint8Array> {
  switch (block.kind) {
    case 'heading':
    case 'paragraph': yield block.text; break;
    case 'list': yield* block.items; break;
    case 'table':
      for (const row of block.rows) {
        yield ''; // The row consumes work even when it has no cells.
        yield* row;
      }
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

function* docInputs(document: readonly DocxBlock[]): Iterable<string | Uint8Array> {
  for (const block of document) yield* blockInputs(block);
}

async function encodeDocx(
  { document }: { document: readonly DocxBlock[] }, { signal }: FileOperationOptions = {},
): Promise<Uint8Array> {
  signal?.throwIfAborted();
  const doc = new Document({ sections: [{ children: document.flatMap(components) }] });
  return Packer.toBuffer(doc);
}

export const docxExporter: FileExporter<readonly DocxBlock[]> = {
  types: [mime],
  async write({ document, limits }, options = {}): Promise<WrittenFile> {
    const budget = writeBudget(limits);
    requireWithin({ count: document.length, max: budget.maxBlocks, message: 'The Word document contains too many blocks.' });
    checkInputs({ inputs: docInputs(document), budget });
    return writeBounded({ mime, format: 'Word document', budget, encode: () => encodeDocx({ document }, options) }, options);
  },
};

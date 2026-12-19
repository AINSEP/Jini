import ExcelJS from 'exceljs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import yauzl from 'yauzl';
import { describe, expect, it } from 'vitest';
import { createFileReader, FileProcessingError } from '../src/base/index.js';
import { guardOfficeArchive } from '../src/read/archive.js';
import { resolveLimits } from '../src/base/limits.js';
import { docxExtractor } from '../src/read/docx.js';
import { pdfExtractor } from '../src/read/pdf.js';
import { xlsxExtractor } from '../src/read/xlsx.js';
import { docxExporter } from '../src/write/docx.js';
import { mergePdfs, pdfExporter } from '../src/write/pdf.js';
import { pptxExporter } from '../src/write/pptx.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');
const unsafeLimits = { maxOutputBytes: 1 };
const archiveSignature = [80, 75, 3, 4];

async function fixturePdf(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  pdf.addPage().drawText('First page', { font });
  pdf.addPage().drawText('Second page', { font });
  return pdf.save();
}

const reader = createFileReader({ roots: {} }, {
  limits: { maxPages: 1, maxRows: 1 },
  extractors: [pdfExtractor, docxExtractor, xlsxExtractor],
});

function read(bytes: Uint8Array, cursor?: string) {
  return reader.read({ attachmentId: 'file', ...(cursor === undefined ? {} : { cursor }) }, {
    attachments: { resolveAttachment: () => ({ bytes, name: 'renamed.txt', mime: 'text/plain' }) },
  });
}

async function archivePart(bytes: Uint8Array, name: string): Promise<string> {
  const zip = await yauzl.fromBufferPromise(Buffer.from(bytes),
    { lazyEntries: true, validateEntrySizes: true, strictFileNames: true });
  try {
    for await (const entry of zip.eachEntry()) {
      if (entry.fileName !== name) continue;
      const parts: Buffer[] = [];
      for await (const chunk of await zip.openReadStreamPromise(entry)) parts.push(chunk);
      return Buffer.concat(parts).toString('utf8');
    }
    throw new Error(`Expected ZIP part ${name}`);
  } finally { zip.close(); }
}

describe('opt-in format adapters', () => {
  it('extracts at most the requested page count and resumes the PDF', async () => {
    const bytes = await fixturePdf();
    expect(await read(bytes)).toMatchObject({ ok: true, content: { kind: 'pages', pages: ['First page'], nextCursor: '1' } });
    expect(await read(bytes, '1')).toMatchObject({ ok: true, content: { kind: 'pages', pages: ['Second page'] } });
  });

  it('round-trips DOCX headings, paragraphs, lists and tables as text', async () => {
    const { mime, bytes } = await docxExporter.write({ document: [
      { kind: 'heading', text: 'An actual document' },
      { kind: 'paragraph', text: 'Body text' },
      { kind: 'list', items: ['First item'] },
      { kind: 'table', rows: [['Table cell']] },
      { kind: 'image', bytes: png, type: 'png', width: 1, height: 1 },
    ], limits: {} });
    expect(mime).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    const result = await read(bytes);
    expect(result.ok).toBe(true);
    for (const line of ['An actual document', 'Body text', 'First item', 'Table cell']) {
      expect(JSON.stringify(result)).toContain(line);
    }
  });

  it('writes a 100-by-11 DOCX table without counting its cells as blocks', async () => {
    const rows = Array.from({ length: 100 }, (_, row) =>
      Array.from({ length: 11 }, (_, column) => `cell-${row}-${column}`));
    const { bytes } = await docxExporter.write({ document: [{ kind: 'table', rows }], limits: {} });
    const xml = await archivePart(bytes, 'word/document.xml');
    expect(xml.match(/<w:tr>/g)).toHaveLength(100);
    expect(xml).toContain('cell-99-10');
  });

  it('counts DOCX rows and paragraphs while still checking cell text bytes', async () => {
    const document = [{ kind: 'paragraph', text: 'Intro' }, { kind: 'table', rows: [['one', 'two'], ['three']] }] as const;
    await expect(docxExporter.write({ document, limits: { maxBlocks: 3 } })).resolves.toMatchObject({
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
    await expect(docxExporter.write({ document, limits: { maxBlocks: 2 } })).rejects.toMatchObject({ code: 'too_large' });
    await expect(docxExporter.write({ document, limits: { maxInputBytes: 15 } })).rejects.toMatchObject({ code: 'too_large' });
  });

  it('refuses too many DOCX cells across tables even with no cell text', async () => {
    const emptyRow = Array<string>(5_000).fill('');
    const document = [{ kind: 'table', rows: [emptyRow] }, { kind: 'table', rows: [emptyRow, ['']] }] as const;
    const result = docxExporter.write({ document, limits: {} });
    await expect(result).rejects.toBeInstanceOf(FileProcessingError);
    await expect(result).rejects.toMatchObject({ code: 'too_large', message: 'The Word document contains too many table cells.' });
  });

  it('reads named Excel sheets with headers, row limits and computed display text', async () => {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('Orders');
    sheet.addRows([['Order', 'Total'], ['A', { formula: '1+1', result: 2 }], ['B', 5]]);
    book.addWorksheet('Returns').addRows([['Order'], ['C']]);
    const bytes = new Uint8Array(await book.xlsx.writeBuffer());
    expect(await read(bytes)).toMatchObject({ ok: true, content: { kind: 'workbook', sheets: [
      { name: 'Orders', header: ['Order', 'Total'], rows: [['A', '2']], nextCursor: '1' },
      { name: 'Returns', header: ['Order'], rows: [['C']] },
    ] } });
    const secondPage = await reader.read({ attachmentId: 'file', sheet: 0, cursor: '1' }, {
      attachments: { resolveAttachment: () => ({ bytes, name: 'renamed.txt' }) },
    });
    expect(secondPage).toMatchObject({ ok: true, content: { kind: 'workbook', sheets: [
      { name: 'Orders', header: ['Order', 'Total'], rows: [['B', '5']] },
    ] } });
  });

  it('writes image pages and merges PDFs in the given order', async () => {
    const imagePdf = await pdfExporter.write({ document: [{ image: { bytes: png, type: 'png' }, width: 10, height: 10 }], limits: {} });
    const text = await fixturePdf();
    const merged = await mergePdfs({ inputs: [text, imagePdf.bytes] });
    expect(merged.mime).toBe('application/pdf');
    expect((await PDFDocument.load(merged.bytes)).getPageCount()).toBe(3);
    expect(await read(merged.bytes)).toMatchObject({ content: { pages: ['First page'] } });
    await expect(mergePdfs({ inputs: [text, imagePdf.bytes] }, { limits: { maxPages: 2 } })).rejects.toMatchObject({ code: 'too_large' });
  });

  it('refuses to write a PDF with no pages', async () => {
    const result = pdfExporter.write({ document: [], limits: {} });
    await expect(result).rejects.toBeInstanceOf(FileProcessingError);
    await expect(result).rejects.toMatchObject({ code: 'denied', message: 'The PDF must contain at least one page.' });
  });

  it('refuses to merge a PDF with no inputs', async () => {
    const result = mergePdfs({ inputs: [] });
    await expect(result).rejects.toBeInstanceOf(FileProcessingError);
    await expect(result).rejects.toMatchObject({ code: 'denied', message: 'The merged PDF must contain at least one page.' });
  });

  it('writes slides with title, text blocks, images and speaker notes', async () => {
    const image = { bytes: png, type: 'png' as const, x: 1, y: 1, w: 1, h: 1 };
    const slide = { title: 'Deck title', text: [{ text: 'A text block', x: 1, y: 3, w: 4, h: 1 }], images: [image], notes: 'Speaker note' };
    const result = await pptxExporter.write({ document: [slide], limits: {} });
    expect(result.mime).toBe('application/vnd.openxmlformats-officedocument.presentationml.presentation');
    expect([...result.bytes.slice(0, 4)]).toEqual(archiveSignature);
    const slideXml = await archivePart(result.bytes, 'ppt/slides/slide1.xml');
    expect(slideXml).toContain('Deck title');
    expect(slideXml).toContain('A text block');
    expect(slideXml).toContain('<p:pic>');
    expect(await archivePart(result.bytes, 'ppt/notesSlides/notesSlide1.xml')).toContain('Speaker note');
    await expect(pptxExporter.write({ document: [slide, slide], limits: { maxSlides: 1 } })).rejects.toMatchObject({ code: 'too_large' });
  });

  it('exports deck metadata and native slide elements with styles and image descriptions', async () => {
    const frame = { x: 1, y: 2, w: 3, h: 1 };
    const { bytes } = await pptxExporter.write({
      document: {
        title: 'Quarterly review',
        subject: 'Results',
        author: 'Planning team',
        slides: [{
          background: '112233',
          shapes: [{ ...frame, shape: 'roundRect', fill: 'ABCDEF', stroke: '102030' }],
          text: [{ ...frame, text: 'Editable text', fontFace: 'Arial', fontSize: 21, bold: true, color: '334455', align: 'center' }],
          images: [{ ...frame, type: 'png', bytes: png, altText: 'Revenue chart' }],
        }],
      },
      limits: {},
    });
    const metadata = await archivePart(bytes, 'docProps/core.xml');
    expect(metadata).toContain('<dc:title>Quarterly review</dc:title>');
    expect(metadata).toContain('<dc:subject>Results</dc:subject>');
    expect(metadata).toContain('<dc:creator>Planning team</dc:creator>');
    const xml = await archivePart(bytes, 'ppt/slides/slide1.xml');
    expect(xml).toMatch(/<p:bg>[\s\S]*?<a:srgbClr val="112233"/);
    expect(xml).toContain('<a:prstGeom prst="roundRect"');
    expect(xml).toContain('<a:srgbClr val="ABCDEF"');
    expect(xml).toContain('<a:srgbClr val="102030"');
    expect(xml).toContain('<a:t>Editable text</a:t>');
    expect(xml).toContain('sz="2100"');
    expect(xml).toContain('b="1"');
    expect(xml).toContain('typeface="Arial"');
    expect(xml).toContain('algn="ctr"');
    expect(xml).toContain('descr="Revenue chart"');
  });

  it('escapes PowerPoint font attributes and rejects non-RGB style values', async () => {
    const { bytes } = await pptxExporter.write({
      document: [{ text: [{ x: 1, y: 1, w: 1, h: 1, text: 'Editable', fontFace: 'A" & B' }] }], limits: {},
    });
    expect(await archivePart(bytes, 'ppt/slides/slide1.xml')).toContain('typeface="A&quot; &amp; B"');
    await expect(pptxExporter.write({
      document: [{ background: 'invalid" style="value' }], limits: {},
    })).rejects.toMatchObject({ code: 'denied', message: 'PowerPoint colors must be six-digit RGB hex values.' });
  });

  it('bounds oversized slide metadata and shape work', async () => {
    await expect(pptxExporter.write({
      document: { title: 'x'.repeat(51), slides: [] }, limits: { maxInputBytes: 50 },
    })).rejects.toMatchObject({ code: 'too_large', message: 'The source content exceeds the input byte limit.' });
    const shape = { shape: 'ellipse' as const, x: 0, y: 0, w: 1, h: 1 };
    await expect(pptxExporter.write({
      document: [{ shapes: Array.from({ length: 10 }, () => shape) }], limits: { maxBlocks: 5 },
    })).rejects.toMatchObject({ code: 'too_large', message: 'The document contains too many text or image blocks.' });
  });

  it('refuses to return encoded output above its byte limit', async () => {
    await expect(pdfExporter.write({ document: [{ width: 10, height: 10 }], limits: unsafeLimits })).rejects.toMatchObject({ code: 'too_large' });
    await expect(docxExporter.write({ document: [{ kind: 'paragraph', text: 'text' }], limits: unsafeLimits })).rejects.toMatchObject({ code: 'too_large' });
    await expect(pptxExporter.write({ document: [{ title: 'title' }], limits: unsafeLimits })).rejects.toMatchObject({ code: 'too_large' });
  });
});

it('refuses an Office archive over the expanded limit before parsing', async () => {
  const { bytes } = await docxExporter.write({ document: [{ kind: 'paragraph', text: 'abc'.repeat(100) }], limits: {} });
  const limited = createFileReader({ roots: {} }, { extractors: [docxExtractor], limits: { maxExpandedBytes: 100 } });
  const result = await limited.read({ attachmentId: 'file' }, {
    attachments: { resolveAttachment: () => ({ bytes, name: 'document.docx' }) },
  });
  expect(result).toMatchObject({ ok: false, code: 'too_large' });
});

it('rejects an incomplete ZIP directory during Office archive inspection', async () => {
  const { bytes } = await docxExporter.write({ document: [{ kind: 'paragraph', text: 'Example' }], limits: {} });
  const incomplete = bytes.subarray(0, bytes.length - 1);
  await expect(guardOfficeArchive({
    bytes: incomplete,
    limits: resolveLimits({ maxInputBytes: bytes.length }),
  })).rejects.toThrow(/end of central directory/i);
});

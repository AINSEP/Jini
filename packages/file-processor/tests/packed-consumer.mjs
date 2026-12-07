import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createFileReader } from '@jini-ai/file-processor';

async function read({ bytes, extractors = [] }) {
  const reader = createFileReader({ roots: {} }, { extractors });
  return reader.read({ attachmentId: 'upload' }, {
    attachments: { resolveAttachment: () => ({ bytes, name: 'data.csv', mime: 'text/csv' }) },
  });
}

async function testWithoutPeers() {
  for (const name of ['unpdf', 'mammoth', 'exceljs', 'pdf-lib', 'pptxgenjs', 'docx']) {
    assert.throws(() => import.meta.resolve(name), { code: 'ERR_MODULE_NOT_FOUND' });
  }
  const result = await read({ bytes: Buffer.from('Month,Sales\nApril,12') });
  assert.deepEqual(result.content, { kind: 'csv', header: ['Month', 'Sales'], rows: [['April', '12']] });
}

async function testPdfReader() {
  assert.throws(() => import.meta.resolve('pdf-lib'), { code: 'ERR_MODULE_NOT_FOUND' });
  const { pdfExtractor } = await import('@jini-ai/file-processor/read/pdf');
  const fixture = await readFile(new URL('./packed-text.b64', import.meta.url), 'utf8');
  const bytes = Buffer.from(fixture, 'base64');
  const parsed = await read({ bytes, extractors: [pdfExtractor] });
  assert.deepEqual(parsed.content, { kind: 'pages', pages: ['Packed PDF'] });
}

async function testPdfWriter() {
  const { pdfExporter } = await import('@jini-ai/file-processor/write/pdf');
  const { PDFDocument } = await import('pdf-lib');
  const written = await pdfExporter.write({ document: [{ width: 72, height: 72 }], limits: {} });
  assert.equal((await PDFDocument.load(written.bytes)).getPageCount(), 1);
}

if (process.argv[2] === 'base') await testWithoutPeers();
if (process.argv[2] === 'read-pdf') await testPdfReader();
if (process.argv[2] === 'write-pdf') await testPdfWriter();

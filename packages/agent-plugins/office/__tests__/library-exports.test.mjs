/** Every format Office can export is saved to the Library under the Library's own check. The files
 * here come from the real exporters, so a new format, or a changed writer, is caught on either side. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import * as yauzl from 'yauzl';
import { createYauzlAgentPluginArchiveReader } from '@jini-ai/agent-plugins/lifecycle/yauzl';
import {
  InMemoryAssetBlobRepo, InMemoryAssetRenditionRepo, InMemoryBlobStore, InMemoryMediaRepo, decideMediaOriginalForAsset,
  uploadMedia, validateDocumentIngress,
} from '@jini-ai/cms/media';
import { createDocumentArchiveReader } from '@jini-ai/cms/media/site/document-archive';
import { detectCsvDelimiter } from '@jini-ai/file-processor/csv-dialect';
import { readDocxHtml, readWordText } from '@jini-ai/file-processor/read/docx';
import { readXlsx } from '@jini-ai/file-processor/read/xlsx';
import { docxExporter } from '@jini-ai/file-processor/write/docx';
import { pdfHtmlExporter } from '@jini-ai/file-processor/write/pdf/html';
import { xlsxExporter } from '@jini-ai/file-processor/write/xlsx';
import { parseRangeHeader } from '@jini-ai/http-kit/range';
import { bindDocx } from '@jini-ai/office/docs/docx';
import { bindPrint } from '@jini-ai/office/docs/print';
import { editorExportInput } from '@jini-ai/office/export';
import { blankSlide, deckExport, deckExportMime } from '@jini-ai/office/slides';
import { createSlideRenderer } from '@jini-ai/office/slides/pptx';
import { createWorkbookPort } from '@jini-ai/office/spreadsheets';
import { encodeWorkbook } from '@jini-ai/office/spreadsheets/xlsx';
import { createMemoryUnitOfWork } from '@jini-ai/office/testing';

const source = { title: 'Plan', html: '<h1>Plan</h1><p>First <strong>draft</strong></p>' };
const { exportDocx } = bindDocx({ readDocxHtml, readWordText, docxExporter });
const exportPrint = bindPrint({ pdfHtmlExporter });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/pksAAAAASUVORK5CYII=', 'base64');

async function exportSheet(format) {
  const processor = { readXlsx, writeXlsx: xlsxExporter.write, detectCsvDelimiter };
  const workbooks = createWorkbookPort(createMemoryUnitOfWork().store('spreadsheets'), { encode: encodeWorkbook(processor) });
  await workbooks.create({ ref: 'plan', title: 'Plan' });
  await workbooks.edit({ ref: 'plan', expectedRevision: 1, patch: { op: 'sheet.set_range', range: 'A1:B1', values: [['Plan', 1]] } });
  return workbooks.export({ ref: 'plan', format });
}

async function exportDeck(format) {
  const { bytes: pdf } = await exportPrint(source, 'pdf');
  const renderer = createSlideRenderer({ open: async () => ({
    load: async () => {}, print: async () => pdf, close: async () => {},
    captureScreenshot: async () => ({ bytes: png, mime: 'image/png', width: 1, height: 1 }),
  }) });
  const deck = { id: 'deck', revision: 1, title: 'Plan', theme: 'paper', canUndo: false, slides: [{ id: 'one', content: blankSlide('title') }] };
  return { name: `Plan.${format}`, mimeType: deckExportMime[format], bytes: await renderer.render(deck, async () => '<p>Plan</p>', format, 0) };
}

const editorExports = {
  csv: () => exportSheet('csv'), xlsx: () => exportSheet('xlsx'), docx: () => exportDocx(source),
  pdf: () => exportPrint(source, 'pdf'), md: () => exportPrint(source, 'md'), html: () => exportPrint(source, 'html'),
};
const deckFormats = deckExport.shape.format.options;
const archiveReader = createDocumentArchiveReader({ yauzl, createArchiveReader: createYauzlAgentPluginArchiveReader });

function library() {
  let id = 0;
  return { createHash, clock: { nowMs: () => 0 }, idGen: { newId: () => `file-${++id}` }, mediaRepo: new InMemoryMediaRepo({}),
    blobRepo: new InMemoryAssetBlobRepo({}), renditionRepo: new InMemoryAssetRenditionRepo({}), blobStore: new InMemoryBlobStore(),
    documentArchiveReader: archiveReader };
}
const save = (deps, { file, kind }) => uploadMedia({ deps, input: { workspaceId: 'site', kind, bytes: file.bytes, filename: file.name,
  contentType: file.mimeType, createdByPrincipal: 'person' } });

test('names an exporter for every editor format', () => {
  assert.deepEqual(Object.keys(editorExports).sort(), [...editorExportInput.shape.format.options].sort());
});

for (const [format, run] of Object.entries(editorExports)) {
  test(`the Library's document check admits an exported ${format} file`, async () => {
    const file = await run();
    await validateDocumentIngress({ filename: file.name, bytes: file.bytes }, { archiveReader });
    assert.equal((await save(library(), { file, kind: 'document' })).media.kind, 'document');
  });
}

for (const format of deckFormats.filter(name => name !== 'png')) {
  test(`the Library's document check admits a deck exported as ${format}`, async () => {
    const file = await exportDeck(format);
    await validateDocumentIngress({ filename: file.name, bytes: file.bytes }, { archiveReader });
  });
}

test('a slide exported as png is a picture: the document check refuses it and the media check admits it', async () => {
  const file = await exportDeck('png');
  await assert.rejects(validateDocumentIngress({ filename: file.name, bytes: file.bytes }, { archiveReader }), /document type must be/);
  assert.equal((await save(library(), { file, kind: 'media' })).media.kind, 'media');
});

test('an exported html file leaves the Library only as a download', async () => {
  const deps = library();
  const { media } = await save(deps, { file: await editorExports.html(), kind: 'document' });
  const blob = await deps.blobRepo.findByHash({ workspaceId: 'site', sha256: media.source.sha256 });
  for (const rangeHeader of [undefined, 'bytes=0-9']) {
    const reply = await decideMediaOriginalForAsset({ deps: { blobStore: deps.blobStore, parseRangeHeader }, media, blob, rangeHeader });
    const headers = Object.fromEntries(reply.headers);
    assert.equal(headers['Content-Type'], 'application/octet-stream');
    assert.match(headers['Content-Disposition'], /^attachment;.*Plan\.html$/);
    assert.equal(headers['X-Content-Type-Options'], 'nosniff');
  }
});

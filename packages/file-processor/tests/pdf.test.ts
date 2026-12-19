import { readFile } from 'node:fs/promises';
import { PDFDocument, PDFName, degrees } from 'pdf-lib';
import { expect, it } from 'vitest';
import { resolveLimits } from '../src/base/limits.js';
import { pdfExtractor } from '../src/read/pdf.js';
import { flattenPdf, mergePdfs, pdfExporter } from '../src/write/pdf.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64');
const name = 'sample.pdf';

it('extracts selected pages in caller order with viewer spacing, rotated boxes and scan detection', async () => {
  const doc = await PDFDocument.create();
  const text = doc.addPage([200, 300]);
  text.setRotation(degrees(90));
  text.drawText('First', { x: 20, y: 250, size: 12 });
  text.drawText('word', { x: 60, y: 250, size: 12 });
  const scan = doc.addPage([200, 300]);
  scan.drawImage(await doc.embedPng(png), { width: 200, height: 300 });
  doc.addPage([200, 300]);
  const bytes = await doc.save();
  const input = { bytes, name, limits: resolveLimits({ maxPages: 2 }) };

  const first = await pdfExtractor.extract(input, { pages: [2, 1, 3], layout: true });
  expect(first.pages).toEqual(['', 'First word']);
  expect(first.nextCursor).toBe('2');
  expect(first.layout).toMatchObject([
    { page: 2, width: 200, height: 300, scanned: true, runs: [] },
    { page: 1, width: 300, height: 200, scanned: false, runs: [{ text: 'First' }, { text: 'word' }] },
  ]);
  expect(first.layout?.[1]?.runs[0]?.height).toBeGreaterThan(0.1);
  expect(await pdfExtractor.extract(input, { pages: [2, 1, 3], cursor: 2, layout: true })).toEqual({
    kind: 'pages', pages: [''], layout: [{ page: 3, width: 200, height: 300, scanned: false, runs: [] }],
  });
  await expect(pdfExtractor.extract(input, { pages: [1, 1] })).rejects.toMatchObject({
    code: 'denied', message: 'Selected PDF page numbers must be unique.',
  });
  await expect(pdfExtractor.extract(input, { pages: [4] })).rejects.toMatchObject({
    code: 'denied', message: 'Select one or more PDF pages between 1 and 3.',
  });
});

it('flattens visible form values and preserves unrelated annotations', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  const field = pdf.getForm().createTextField('customer');
  field.addToPage(page, { x: 50, y: 500, width: 200, height: 25 });
  field.setText('Visible form value');
  page.node.addAnnot(pdf.context.register(pdf.context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: [50, 400, 80, 420],
  })));
  const { bytes } = await flattenPdf({ bytes: await pdf.save() });
  const flat = await PDFDocument.load(bytes);
  expect(flat.getForm().getFields()).toEqual([]);
  expect(flat.getPage(0).node.Annots()?.size()).toBe(1);
  expect((await pdfExtractor.extract({ bytes, name, limits: resolveLimits({}) })).pages).toEqual(['Visible form value']);
});

it('rejects encrypted and certification-restricted merge or flatten inputs with typed errors', async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  pdf.catalog.set(PDFName.of('Perms'), pdf.context.obj({ DocMDP: pdf.context.obj({}) }));
  const certified = await pdf.save();
  await expect(mergePdfs({ inputs: [certified] })).rejects.toMatchObject({
    code: 'denied', message: 'A certified PDF with document modification restrictions cannot be edited or merged.',
  });

  const encrypted = await readFile(new URL('./fixtures/pdf-password.pdf', import.meta.url));
  await expect(flattenPdf({ bytes: encrypted })).rejects.toMatchObject({
    code: 'denied', message: 'Encrypted PDFs cannot be edited or merged.',
  });
  await expect(pdfExtractor.extract({ bytes: encrypted, name, limits: resolveLimits({}) })).rejects.toMatchObject({
    code: 'denied', message: 'Encrypted PDFs cannot be read.',
  });
  const restricted = await readFile(new URL('./fixtures/pdf-permissions.pdf', import.meta.url));
  await expect(pdfExtractor.extract({ bytes: restricted, name, limits: resolveLimits({}) })).rejects.toMatchObject({
    code: 'denied', message: 'Encrypted or permission-restricted PDFs cannot be read.',
  });
});

it('merges titled, selected, scaled inputs in order while preserving flattened text', async () => {
  const doc = await PDFDocument.create();
  doc.addPage([200, 300]).drawText('First source page');
  const page = doc.addPage([400, 600]);
  const field = doc.getForm().createTextField('label');
  field.addToPage(page, { x: 30, y: 300, width: 220, height: 30 });
  field.setText('Flattened label');
  const source = await doc.save();
  const { bytes } = await mergePdfs({ title: 'Selected pages', inputs: [
    { bytes: source, pages: [2, 1], scale: 0.5 }, { bytes: source, pages: [1] },
  ] }, { limits: { maxPages: 3 } });
  const merged = await PDFDocument.load(bytes);
  expect(merged.getTitle()).toBe('Selected pages');
  expect(merged.getPages().map(page => page.getSize())).toEqual([
    { width: 200, height: 300 }, { width: 100, height: 150 }, { width: 200, height: 300 },
  ]);
  expect((await pdfExtractor.extract({ bytes, name, limits: resolveLimits({}) })).pages)
    .toEqual(['Flattened label', 'First source page', 'First source page']);
});

it('embeds selectable non-Latin text with measured wrapping and PDF metadata', async () => {
  const { bytes } = await pdfExporter.write({ document: {
    title: 'Text export',
    pages: [{ width: 200, height: 300, background: '#EEEEEE', text: [
      { text: 'Καλημέρα\r\nПривет мир', x: 20, y: 260, size: 12, maxWidth: 62 },
    ] }],
  }, limits: {} });
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.getTitle()).toBe('Text export');
  expect(Buffer.from(await pdf.save({ useObjectStreams: false })).toString('latin1')).toContain('/FontFile2');
  const output = await pdfExtractor.extract({ bytes, name, limits: resolveLimits({}) }, { layout: true });
  expect(output.pages).toEqual(['Καλημέρα\nПривет\nмир']);
  expect(output.layout?.[0]?.runs.map(run => run.text)).toEqual(['Καλημέρα', 'Привет', 'мир']);
});

it('reports the unsupported code point instead of writing a missing glyph', async () => {
  await expect(pdfExporter.write({ document: [{ width: 200, height: 300,
    text: [{ text: '界', x: 20, y: 260 }] }], limits: {} })).rejects.toMatchObject({
    code: 'denied', message: 'The PDF font does not cover U+754C.',
  });
});

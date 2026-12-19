import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { PDFBool, PDFDocument, PDFHexString, PDFName } from 'pdf-lib';
import { expect, it } from 'vitest';
import { resolveLimits } from '../src/base/limits.js';
import { openPdfViewer, pdfExtractor } from '../src/read/pdf.js';
import { fillPdfForm, flattenPdf, inspectPdfForm, mergePdfs, splitPdf } from '../src/write/pdf.js';

async function hybridForm(needsRendering = false) {
  const pdf = await PDFDocument.create();
  const first = pdf.addPage([200, 300]);
  first.drawText('Cover');
  const page = pdf.addPage([300, 400]);
  const form = pdf.getForm();
  const name = form.createTextField('name');
  name.addToPage(page, { x: 25, y: 240, width: 170, height: 20 });
  const region = form.createDropdown('region');
  region.acroField.setOptions([
    { value: PDFHexString.fromText('N'), display: PDFHexString.fromText('North') },
    { value: PDFHexString.fromText('S'), display: PDFHexString.fromText('South') },
  ]);
  region.addToPage(page, { x: 25, y: 200 });
  const checked = form.createCheckBox('confirmed');
  checked.addToPage(page, { x: 25, y: 160 });
  const acro = pdf.catalog.getAcroForm()!;
  acro.dict.set(PDFName.of('XFA'), pdf.context.register(pdf.context.stream('<template/>')));
  if (needsRendering) pdf.catalog.set(PDFName.of('NeedsRendering'), PDFBool.True);
  return pdf.save({ updateFieldAppearances: false });
}

it('fills hybrid fallback widgets with a supplied appearance font and saves choice export values', async () => {
  const bytes = await hybridForm();
  const structure = await inspectPdfForm({ bytes });
  expect(structure).toMatchObject({ pageCount: 2, xfa: true, acroFormFallback: true });
  expect(structure.pageSizes).toEqual([{ width: 200, height: 300 }, { width: 300, height: 400 }]);
  expect(structure.fields).toContainEqual(expect.objectContaining({
    name: 'region', type: 'dropdown', options: ['N', 'S'], optionLabels: ['North', 'South'],
    widgets: [expect.objectContaining({ page: 2, x: expect.any(Number) })],
  }));
  const appearanceFont = await readFile(createRequire(import.meta.url).resolve('dejavu-fonts-ttf/ttf/DejaVuSansMono-Oblique.ttf'));
  const values = { name: 'Ελληνικά', confirmed: true, region: 'S' };
  const filled = await fillPdfForm({ bytes, appearanceFont, values });
  const updated = await inspectPdfForm({ bytes: filled.bytes });
  expect(updated.xfa).toBe(false);
  expect(Object.fromEntries(updated.fields.map(({ name, value }) => [name, value]))).toEqual(values);
  const flattened = await fillPdfForm({ bytes, appearanceFont, values, flatten: true });
  expect((await inspectPdfForm({ bytes: flattened.bytes })).fields).toEqual([]);
  const text = await pdfExtractor.extract({
    bytes: flattened.bytes, name: 'form.pdf', limits: resolveLimits({}),
  });
  expect(text.pages[1]).toContain('Ελληνικά');
  expect(text.pages[1]).toContain('South');
  await expect(fillPdfForm({ bytes, values: { region: 'North' } })).rejects.toMatchObject({ code: 'denied' });
});

it('splits overlapping inclusive ranges into separate PDFs and rejects dynamic XFA', async () => {
  const bytes = await hybridForm();
  const split = await splitPdf({ bytes, ranges: [{ start: 2, end: 2 }, { start: 1, end: 2 }] });
  const outputs = await Promise.all(split.map(file => PDFDocument.load(file.bytes)));
  expect(outputs.map(output => output.getPages().map(page => page.getWidth()))).toEqual([[300], [200, 300]]);
  expect(outputs.map(output => output.getForm().getFields())).toEqual([[], []]);
  expect((await PDFDocument.load((await mergePdfs({ inputs: [bytes] })).bytes)).getPageCount()).toBe(2);
  await expect(splitPdf({ bytes, ranges: [{ start: 1, end: 3 }] })).rejects.toMatchObject({ code: 'denied' });
  const dynamic = await hybridForm(true);
  await expect(flattenPdf({ bytes: dynamic })).rejects.toMatchObject({ code: 'denied', reason: 'xfa', message: expect.stringContaining('XFA') });
  await expect(openPdfViewer({ bytes: dynamic })).resolves.toMatchObject({ kind: 'unsupported', reason: 'xfa' });
  const viewer = await openPdfViewer({ bytes });
  if (viewer.kind !== 'ok') throw new Error(viewer.reason);
  try {
    expect(await viewer.value.text({ page: 1 })).toEqual({ page: 1, text: 'Cover' });
  } finally { await viewer.value.close(); }
});


it('inspects a certified document while refusing edits that would invalidate its restrictions', async () => {
  const doc = await PDFDocument.create();
  doc.setTitle('Restricted agreement');
  doc.addPage();
  doc.catalog.set(PDFName.of('Perms'), doc.context.obj({ DocMDP: doc.context.register(doc.context.obj({ Type: 'Sig' })) }));
  const bytes = await doc.save();
  expect(await inspectPdfForm({ bytes })).toMatchObject({
    encrypted: false, signed: true, pageCount: 1, metadata: { title: 'Restricted agreement' },
  });
  await expect(flattenPdf({ bytes })).rejects.toMatchObject({ reason: 'signed', code: 'denied' });
});


it('classifies a trailer encryption marker before attempting to parse encrypted objects', async () => {
  const header = '%PDF-1.7\n';
  const bytes = new TextEncoder().encode(header
    + '3 0 obj\n<< /Type /XRef /Encrypt 2 0 R /Length 0 >>\nstream\nendstream\nendobj\n'
    + `startxref\n${header.length}\n%%EOF`);
  expect(await inspectPdfForm({ bytes })).toEqual({
    pageCount: null, encrypted: true, signed: null, xfa: null, acroFormFallback: null,
    fields: [], pageSizes: [], metadata: {},
  });
  await expect(flattenPdf({ bytes })).rejects.toMatchObject({ reason: 'encrypted', code: 'denied' });
});

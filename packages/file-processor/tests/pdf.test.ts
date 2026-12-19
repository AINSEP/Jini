import { readFile } from 'node:fs/promises';
import { PDFDocument, PDFHexString, PDFName, degrees } from 'pdf-lib';
import { expect, it } from 'vitest';
import { getDocumentProxy, getResolvedPDFJS } from 'unpdf';
import { resolveLimits } from '../src/base/limits.js';
import { pdfExtractor } from '../src/read/pdf.js';
import { openPdfRaster } from '../src/read/pdf-raster.js';
import { createTextPdf, editPdfPages, flattenPdf, mergePdfs, pdfExporter } from '../src/write/pdf.js';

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
  page.setCropBox(12, 20, 360, 550);
  const field = doc.getForm().createTextField('label');
  field.addToPage(page, { x: 30, y: 300, width: 220, height: 30 });
  field.setText('Flattened label');
  const source = await doc.save();
  const { bytes } = await mergePdfs({ title: 'Selected pages', inputs: [
    { bytes: source, pages: [2, 1], scale: 0.5 }, { bytes: source, pages: [1] },
  ] }, { limits: { maxPages: 3 } });
  const merged = await PDFDocument.load(bytes);
  expect(merged.getTitle()).toBe('Selected pages');
  expect(merged.getPage(0).getCropBox()).toEqual({ x: 6, y: 10, width: 180, height: 275 });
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

it('paints PDF export frames in scene order and leaves the foreground text selectable', async () => {
  const { bytes } = await pdfExporter.write({ limits: {}, document: {
    pages: [{ width: 960, height: 540, background: '#112233', graphics: [
      { kind: 'rectangle', x: 48, y: 60, width: 200, height: 50, color: '#334455' },
      { kind: 'image', x: 22, y: 36, width: 80, height: 60, bytes: png, type: 'png' },
      { kind: 'text', x: 100, y: 94, text: 'Quarterly figures', color: '#FFFFFF', size: 16 },
    ] }],
  } });
  const proxy = await getDocumentProxy(Uint8Array.from(bytes));
  try {
    const { OPS } = await getResolvedPDFJS();
    const page = await proxy.getPage(1);
    const ops = await page.getOperatorList();
    const image = ops.fnArray.indexOf(OPS.paintImageXObject);
    const text = ops.fnArray.indexOf(OPS.showText);
    expect(image).toBeGreaterThan(0);
    const rectangle = ops.fnArray.lastIndexOf(OPS.constructPath, image);
    expect(rectangle).toBeGreaterThanOrEqual(0);
    expect(rectangle).toBeLessThan(image);
    const imageSave = ops.fnArray.lastIndexOf(OPS.save, image);
    const transforms = ops.argsArray.slice(imageSave + 1, image).filter((_, index) =>
      ops.fnArray[imageSave + 1 + index] === OPS.transform);
    // PDF writers may issue separate translation and scaling operators for the frame.
    expect(transforms).toContainEqual([1, 0, 0, 1, 22, 36]);
    expect(transforms).toContainEqual([80, 0, 0, 60, 0, 0]);
    expect(text).toBeGreaterThan(image);
  } finally { await proxy.loadingTask.destroy(); }
  expect((await pdfExtractor.extract({ bytes, name, limits: resolveLimits({}) })).pages)
    .toEqual(['Quarterly figures']);
});

it('generates a selectable Unicode appearance for a form field missing its appearance stream', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage();
  const field = pdf.getForm().createTextField('recipient');
  field.addToPage(page, { x: 50, y: 500, width: 240, height: 30 });
  field.setText('Привет');
  for (const widget of field.acroField.getWidgets()) widget.dict.delete(PDFName.of('AP'));
  const original = await pdf.save({ updateFieldAppearances: false });
  const { bytes } = await flattenPdf({ bytes: original });
  expect((await PDFDocument.load(bytes)).getForm().getFields()).toEqual([]);
  expect((await pdfExtractor.extract({ bytes, name, limits: resolveLimits({}) })).pages).toEqual(['Привет']);
});

it('merges a stream in order and resizes selected pages independently on each axis', async () => {
  const source = await PDFDocument.create();
  const page = source.addPage([400, 300]);
  page.setCropBox(10, 15, 350, 240);
  page.drawText('Streamed text', { x: 30, y: 100, size: 12 });
  source.addPage().drawText('Unselected page');
  const input = await source.save();
  async function* captures() {
    yield { bytes: input, pages: [1], size: { width: 960, height: 540 } };
    yield { bytes: input, pages: [2], size: { width: 320, height: 180 } };
  }
  const { bytes } = await mergePdfs({ inputs: captures(), title: 'Captures' });
  const merged = await PDFDocument.load(bytes);
  expect(merged.getTitle()).toBe('Captures');
  expect(merged.getPages().map(item => item.getSize())).toEqual([
    { width: 960, height: 540 }, { width: 320, height: 180 },
  ]);
  expect(merged.getPage(0).getCropBox()).toEqual({ x: 24, y: 27, width: 840, height: 432 });
  const proxy = await getDocumentProxy(Uint8Array.from(bytes));
  try {
    const content = await (await proxy.getPage(1)).getTextContent();
    const run = content.items.find(item => 'str' in item && item.str === 'Streamed text');
    if (!run || !('transform' in run)) throw new Error('Expected selectable streamed text');
    for (const [index, value] of [28.8, 0, 0, 21.6, 72, 180].entries()) {
      expect(run.transform[index]).toBeCloseTo(value, 10);
    }
  } finally { await proxy.loadingTask.destroy(); }
});

it('closes the capture iterator on a cumulative input limit without pulling another page', async () => {
  const source = await PDFDocument.create();
  source.addPage();
  const bytes = await source.save();
  const events: string[] = [];
  async function* captures() {
    try {
      events.push('first');
      yield bytes;
      events.push('second');
      yield bytes;
      events.push('third');
      yield bytes;
    } finally {
      events.push('closed');
    }
  }
  await expect(mergePdfs({ inputs: captures() }, { limits: { maxInputBytes: bytes.length } }))
    .rejects.toMatchObject({ message: 'The source content exceeds the input byte limit.' });
  expect(events).toEqual(['first', 'second', 'closed']);
});

it('flows selectable Unicode and counts blank lines at the page boundary', async () => {
  const text = ['Café  Ελληνικά', ...Array<string>(42).fill(''), 'Last line', 'Next page'].join('\r\n');
  const { bytes } = await createTextPdf({ text });
  const pdf = await PDFDocument.load(bytes);
  expect(pdf.getPages().map(page => page.getSize())).toEqual(Array(2).fill({ width: 612, height: 792 }));
  expect((await pdfExtractor.extract({ bytes, name, limits: resolveLimits({}) })).pages)
    .toEqual(['Café Ελληνικά\nLast line', 'Next page']);
});

it('flows with custom margins and leading and preserves every character of an overlong word', async () => {
  const word = 'αβγδεζηθικλμνξοπρστυφχψω';
  const input = {
    text: word, width: 80, height: 80, fontSize: 12, leading: 20,
    margins: { left: 20, right: 20, top: 20, bottom: 40 },
  };
  const { bytes } = await createTextPdf(input);
  const proxy = await getDocumentProxy(Uint8Array.from(bytes));
  try {
    expect(proxy.numPages).toBeGreaterThan(1);
    const chunks: string[] = [];
    for (let index = 1; index <= proxy.numPages; index++) {
      const items = (await (await proxy.getPage(index)).getTextContent()).items;
      const runs = items.filter(item => 'str' in item && item.str);
      expect(runs.length).toBeLessThanOrEqual(2);
      for (const item of runs) {
        if (!('str' in item)) throw new Error('Expected text item');
        expect(item.transform[4]).toBe(20);
        expect(item.transform[5]).toBe(chunks.length % 2 === 0 ? 60 : 40);
        chunks.push(item.str);
      }
    }
    expect(chunks.join('')).toBe(word);
  } finally { await proxy.loadingTask.destroy(); }
  await expect(createTextPdf(input, { limits: { maxPages: 1 } }))
    .rejects.toMatchObject({ message: 'The flowed PDF contains too many pages.' });
});

it('edits the original page leaves and keeps surviving widgets and unrelated annotations', async () => {
  const doc = await PDFDocument.create();
  const first = doc.addPage([200, 300]);
  const second = doc.addPage([300, 400]);
  const shared = doc.getForm().createTextField('shared');
  shared.addToPage(first);
  shared.addToPage(second);
  shared.setText('Visible on both pages');
  const deleted = doc.getForm().createTextField('deleted');
  deleted.addToPage(first);
  second.node.addAnnot(doc.context.register(doc.context.obj({
    Type: 'Annot', Subtype: 'Text', Rect: [10, 10, 20, 20], Contents: PDFHexString.fromText('Keep this'),
  })));
  const reordered = await editPdfPages({ bytes: await doc.save(), change: { kind: 'reorder', pages: [2, 1] } });
  const pageRefs = (await PDFDocument.load(reordered.bytes)).getPages().map(page => page.ref.toString());
  expect(pageRefs).toEqual([second.ref.toString(), first.ref.toString()]);
  const removed = await editPdfPages({ bytes: reordered.bytes, change: { kind: 'delete', pages: [2] } });
  const rotated = await editPdfPages({ bytes: removed.bytes, change: { kind: 'rotate', pages: [1], degrees: -90 } });
  const { bytes } = await editPdfPages({ bytes: rotated.bytes, change: {
    kind: 'image', page: 1, image: { bytes: png, type: 'png', x: 25, y: 35, width: 70, height: 45 },
  } });
  const output = await PDFDocument.load(bytes);
  expect(output.getPageCount()).toBe(1);
  expect(output.getPage(0).getRotation().angle).toBe(270);
  expect(output.getPage(0).ref.toString()).toBe(second.ref.toString());
  expect(output.getPage(0).node.Annots()?.size()).toBe(2);
  expect(output.getForm().getFields().map(field => field.getName())).toEqual(['shared']);
  const field = output.getForm().getTextField('shared');
  expect(field.getText()).toBe('Visible on both pages');
  expect(field.acroField.getWidgets().map(widget => widget.P()?.toString())).toEqual([second.ref.toString()]);
  const proxy = await getDocumentProxy(Uint8Array.from(bytes));
  try {
    const { OPS } = await getResolvedPDFJS();
    const operators = await (await proxy.getPage(1)).getOperatorList();
    expect(operators.fnArray).toContain(OPS.paintImageXObject);
  } finally { await proxy.loadingTask.destroy(); }
});

it('rasterizes a rotated PDF page as PNG and JPEG with bounded dimensions', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([200, 100]);
  page.setRotation(degrees(90));
  page.drawRectangle({ x: 0, y: 0, width: 100, height: 100 });
  const opened = await openPdfRaster({ bytes: await doc.save() });
  try {
    expect(opened.pageCount).toBe(1);
    const image = await opened.raster({ page: 1, longEdge: 120, format: 'png' });
    expect([image.width, image.height]).toEqual([60, 120]);
    expect(Array.from(image.bytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const jpeg = await opened.raster({ page: 1, longEdge: 9000 });
    expect([jpeg.width, jpeg.height]).toEqual([400, 800]);
    expect(Array.from(jpeg.bytes.slice(0, 3))).toEqual([255, 216, 255]);
    await expect(opened.raster({ page: 2 })).rejects.toMatchObject({ code: 'denied' });
  } finally { await opened.close(); }
  const capped = await openPdfRaster({ bytes: await doc.save(), limits: { maxOutputBytes: 8 } });
  try {
    await expect(capped.raster({ page: 1, format: 'png' })).rejects.toMatchObject({ code: 'too_large' });
  } finally { await capped.close(); }
});

import { readFile } from 'node:fs/promises';
import { PDFDocument, popGraphicsState, pushGraphicsState, rgb, translate } from 'pdf-lib';
import { expect, it } from 'vitest';
import { getResolvedPDFJS } from 'unpdf';
import { createPdfCanvasFactory } from '../src/read/unpdf-engine.js';
import { openPdfViewer } from '../src/read/pdf.js';
import { createPdfViewerReader, findPdfSignatureLines, viewerPdfText } from '../src/read/pdf-viewer.js';

it('preserves viewer whitespace and explicit line boundaries', () => {
  const run = (str: string, hasEOL = false) => ({ str, hasEOL, dir: 'ltr', width: 1, height: 1, transform: [], fontName: 'f' });
  expect(viewerPdfText([run('Alpha'), run(' Beta'), run('', true), run('Gamma '), run('Delta')]))
    .toBe('Alpha  Beta\nGamma Delta');
});

it('reads transformed rules and returns signing placement geometry through a supplied loading task', async () => {
  const original = await PDFDocument.create();
  const page = original.addPage([400, 500]);
  page.drawText('Signature: ____________', { x: 40, y: 390, size: 12 });
  page.drawText('Date: ________', { x: 250, y: 390, size: 12 });
  page.pushOperators(pushGraphicsState(), translate(20, 50));
  page.drawLine({ start: { x: 20, y: 100 }, end: { x: 260, y: 100 } });
  page.pushOperators(popGraphicsState());
  const bytes = await original.save();
  const pdfjs = await getResolvedPDFJS();
  const viewer = createPdfViewerReader(data => pdfjs.getDocument({ data, verbosity: 0 }), pdfjs.OPS);
  const opened = await viewer.open({ bytes });
  if (opened.kind !== 'ok') throw new Error(opened.reason);
  const { value } = opened;
  try {
    expect(value.pageCount).toBe(1);
    expect(await value.profile()).toEqual({ hasTextLayer: true, scanned: false });
    expect(await value.text({ page: 1 })).toEqual({ page: 1, text: 'Signature: ____________  Date: ________' });
    expect(await value.extractText()).toEqual({ kind: 'ok', value: [await value.text({ page: 1 })] });
    const layout = await value.layout({ page: 1, forSigning: true });
    expect(layout.lines).toContainEqual({ source: 'rule', x: 0.1, y: 0.7, width: 0.6 });
    expect(layout.placementText?.map(box => box.x)).toEqual([0.1, 0.625]);
    expect(findPdfSignatureLines(layout)).toEqual([
      expect.objectContaining({ kind: 'signature', source: 'text', page: 1, label: 'Signature', x: expect.any(Number) }),
      expect.objectContaining({ kind: 'date', source: 'text', page: 1, label: 'Date', x: expect.any(Number) }),
    ]);
    expect((await value.layout({ page: 1, includeRules: false })).lines.every(line => line.source === 'underscore')).toBe(true);
    expect(bytes.byteLength).toBeGreaterThan(0);
  } finally { await value.close(); }
});

it('reports printed checkboxes from box glyphs, bracket pairs and small stroked squares', async () => {
  const original = await PDFDocument.create();
  const page = original.addPage([400, 500]);
  page.drawText('[ ] Individual', { x: 40, y: 390, size: 12 });
  page.drawText('Company', { x: 60, y: 300, size: 12 });
  page.drawRectangle({ x: 40, y: 298, width: 12, height: 12, borderColor: rgb(0, 0, 0), borderWidth: 1 });
  // A filled bullet of the same size is not a checkbox.
  page.drawRectangle({ x: 40, y: 200, width: 12, height: 12, color: rgb(0, 0, 0) });
  const pdfjs = await getResolvedPDFJS();
  const viewer = createPdfViewerReader(data => pdfjs.getDocument({ data, verbosity: 0 }), pdfjs.OPS);
  const opened = await viewer.open({ bytes: await original.save() });
  if (opened.kind !== 'ok') throw new Error(opened.reason);
  try {
    const boxes = (await opened.value.layout({ page: 1 })).lines.filter(line => line.source === 'checkbox');
    expect(boxes).toEqual([
      expect.objectContaining({ x: 0.1, near: '[ ] Individual', height: expect.any(Number) }),
      { source: 'checkbox', x: 0.1, y: 0.404, width: 0.03, height: 0.024, near: 'Company' },
    ]);
  } finally { await opened.value.close(); }
});

it('classifies invalid, encrypted and permission-restricted PDF viewer loads', async () => {
  await expect(openPdfViewer({ bytes: new TextEncoder().encode('invalid') }))
    .resolves.toEqual({ kind: 'unsupported', reason: 'malformed', message: 'The PDF could not be opened or read.' });
  const encrypted = await readFile(new URL('./fixtures/pdf-password.pdf', import.meta.url));
  await expect(openPdfViewer({ bytes: encrypted })).resolves.toEqual({ kind: 'unsupported', reason: 'encrypted', message: 'The PDF requires a password.' });
  const restricted = await readFile(new URL('./fixtures/pdf-permissions.pdf', import.meta.url));
  await expect(openPdfViewer({ bytes: restricted })).resolves.toEqual({ kind: 'unsupported', reason: 'permission-restricted', message: 'The PDF restricts access to its contents.' });
});


it('distinguishes an empty page from a raster-only scan and bounds rendering to a supplied surface', async () => {
  const { createCanvas } = await import('@napi-rs/canvas');
  const source = await PDFDocument.create();
  const page = source.addPage([400, 200]);
  const png = await source.embedPng(await createCanvas(2, 2).encode('png'));
  page.drawImage(png, { x: 100, y: 30, width: 50, height: 50 });
  const pdfjs = await getResolvedPDFJS();
  const CanvasFactory = await createPdfCanvasFactory({ canvas: await import('@napi-rs/canvas') });
  const reader = createPdfViewerReader(data => pdfjs.getDocument({ data, CanvasFactory, verbosity: 0 }), pdfjs.OPS,
    new Set([pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject]));
  const opened = await reader.open({ bytes: await source.save() });
  if (opened.kind !== 'ok') throw new Error(opened.reason);
  const { value } = opened;
  const surface = createCanvas(1, 1);
  try {
    expect(await value.profile()).toEqual({ hasTextLayer: false, scanned: true });
    expect(await value.extractText()).toMatchObject({ kind: 'unsupported', reason: 'no-text-layer' });
    await value.render({ page: 1, maxWidth: 80, surface: surface as unknown as Parameters<typeof value.render>[0]['surface'] });
    expect([surface.width, surface.height]).toEqual([80, 40]);
  } finally { await value.close(); }
});

it('preserves the password refusal when worker teardown throws synchronously', async () => {
  const bytes = await (await PDFDocument.create()).save();
  const viewer = createPdfViewerReader(() => ({
    promise: Promise.reject(Object.assign(new Error('locked'), { name: 'PasswordException' })),
    destroy() { throw new Error('worker unavailable'); },
  }));
  await expect(viewer.open({ bytes })).resolves.toMatchObject({ kind: 'unsupported', reason: 'encrypted' });
});

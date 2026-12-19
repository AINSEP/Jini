import { readFile } from 'node:fs/promises';
import { PDFDocument, popGraphicsState, pushGraphicsState, translate } from 'pdf-lib';
import { expect, it } from 'vitest';
import { getResolvedPDFJS } from 'unpdf';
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
    expect(await value.text({ page: 1 })).toEqual({ page: 1, text: 'Signature: ____________ Date: ________' });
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

it('classifies invalid, encrypted and permission-restricted PDF viewer loads', async () => {
  await expect(openPdfViewer({ bytes: new TextEncoder().encode('invalid') }))
    .resolves.toEqual({ kind: 'unsupported', reason: 'malformed' });
  const encrypted = await readFile(new URL('./fixtures/pdf-password.pdf', import.meta.url));
  await expect(openPdfViewer({ bytes: encrypted })).resolves.toEqual({ kind: 'unsupported', reason: 'encrypted' });
  const restricted = await readFile(new URL('./fixtures/pdf-permissions.pdf', import.meta.url));
  await expect(openPdfViewer({ bytes: restricted })).resolves.toEqual({ kind: 'unsupported', reason: 'permission-restricted' });
});

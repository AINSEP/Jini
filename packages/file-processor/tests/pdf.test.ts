import { PDFDocument, degrees } from 'pdf-lib';
import { expect, it } from 'vitest';
import { resolveLimits } from '../src/base/limits.js';
import { pdfExtractor } from '../src/read/pdf.js';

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

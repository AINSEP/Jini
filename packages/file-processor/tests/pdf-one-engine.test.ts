import { expect, it } from 'vitest';
import { loadUnpdf } from '../src/read/unpdf-engine.js';

it('reads through the pdfjs-dist the host has, not the copy unpdf bundles', async () => {
  const unpdf = await loadUnpdf();
  const hostPdfJs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  expect((await unpdf.getResolvedPDFJS()).version).toBe(hostPdfJs.version);
});

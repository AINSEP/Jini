import { expect, it, vi } from 'vitest';
import { createPdfCatalog } from '../src/pdf/core/pdf-catalog.js';
import { createPdfLibrary, pdfMime } from '../src/pdf/core/pdf-library.js';

it('skips page counting before reading a large PDF and uses the host cutoff', async () => {
  const entry = { id: 'pdf', name: 'Document.pdf', size: 17 * 1024 * 1024, status: 'local' as const };
  const read = vi.fn(async () => ({ ...entry, bytes: new Uint8Array(4) }));
  const library = { list: () => [entry], read } as unknown as Parameters<typeof createPdfCatalog>[0]['library'];
  const inspect = vi.fn(async () => ({ kind: 'ok', value: { pageCount: 2 } }));
  const api = { inspect } as unknown as Parameters<typeof createPdfCatalog>[0]['api'];
  expect(await createPdfCatalog({ library, api }).list()).toMatchObject([{ pages: null }]);
  expect(read).not.toHaveBeenCalled();
  expect(await createPdfCatalog({ library, api, maxPageCountBytes: entry.size }).list()).toMatchObject([{ pages: 2 }]);
});

it('rejects an oversized read or import before accessing file storage', async () => {
  const read = vi.fn();
  const saveBatch = vi.fn();
  const library = createPdfLibrary({ maxPdfBytes: 3, library: {
    get: () => ({ size: 4, mime: pdfMime }), read, saveBatch,
  } as unknown as Parameters<typeof createPdfLibrary>[0]['library'] });
  await expect(library.read({ id: 'pdf' })).rejects.toMatchObject({ code: 'INPUT' });
  await expect(library.add({ status: 'local', files: [{ name: 'Document.pdf', bytes: new Uint8Array(4) }] })).rejects.toMatchObject({ code: 'INPUT' });
  expect(read).not.toHaveBeenCalled();
  expect(saveBatch).not.toHaveBeenCalled();
});

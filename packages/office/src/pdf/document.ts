import type { OfficeFile } from '../export.js';
import { OfficeError } from '../core/errors.js';
import type { PdfApi, PdfBytes, PdfResult } from './index.js';
import type { PdfDocumentPort, PdfPageEdit, PdfTarget } from './workspace.js';

type DocumentBindings = Pick<PdfDocumentPort, 'list' | 'find'> & {
  api: PdfApi;
  read(target: PdfTarget): Promise<OfficeFile>;
  raster?(input: PdfBytes & { page: number }): Promise<Uint8Array>;
};

type Edit = PdfPageEdit & PdfBytes;

function editPages(api: PdfApi, input: Edit) {
  switch (input.action) {
    case 'rotate': return api.rotate(input);
    case 'reorder': return api.reorder(input);
    case 'delete': return api.deletePages(input);
  }
}

function editedBytes(result: PdfResult<Uint8Array>): Uint8Array {
  if (result.kind === 'ok') return result.value;
  if (result.kind === 'invalid-input') throw new OfficeError('invalid-range', result.message);
  if (result.kind === 'unsupported') throw new OfficeError('bad-format', result.message);
  throw new OfficeError('io-failed', result.message);
}

export function createPdfDocumentPort({ api, read, list, find, raster }: DocumentBindings): PdfDocumentPort {
  return {
    list,
    find,
    inspect: async (target) => api.inspect(await read(target)),
    layout: async ({ ref, ...layout }) => api.layout({ ...await read({ ref }), ...layout }),
    async pageImage({ ref, page }) {
      if (!raster) throw new OfficeError('missing-capability', 'This host has no PDF raster adapter.');
      const { bytes, name } = await read({ ref });
      return { name: `${name.replace(/\.pdf$/iu, '')}-page-${page}.png`, mimeType: 'image/png',
        bytes: await raster({ bytes, page }) };
    },
    async editPages({ ref, ...input }) {
      const file = await read({ ref });
      return { ...file, bytes: editedBytes(await editPages(api, { ...input, bytes: file.bytes })) };
    },
    async export({ ref, values }) {
      const file = await read({ ref });
      if (!values || !Object.keys(values).length) return file;
      return { ...file, bytes: editedBytes(await api.fillForm({ bytes: file.bytes, values })) };
    },
  };
}

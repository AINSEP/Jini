import type { DocumentFailure } from './library-ports.js';
import type { PdfApi } from '../index.js';
import type { PdfLibraryEntry, PdfListEntry } from '../workspace.js';
import type { PdfToolLibrary } from './pdf-library.js';
import type { AsyncPdfSigningService, PdfSigningService } from './pdf-signing-service.js';

/** Counting pages reads the whole file, so very large PDFs show no count instead of slowing the list. */
const maxCached = 1000;

/** Lists PDFs with page counts and signing progress. Library PDFs never change their bytes, so counts are cached by ID. */
export function createPdfCatalog({ library, api, signing, report, maxPageCountBytes = 16 * 1024 * 1024 }: { library: PdfToolLibrary; api: PdfApi; signing?: Pick<PdfSigningService, 'summary'> | Pick<AsyncPdfSigningService, 'summary'>; report?: DocumentFailure | undefined; maxPageCountBytes?: number | undefined }) {
  const counts = new Map<string, number | null>();
  const count = async (entry: PdfLibraryEntry) => {
    if (counts.has(entry.id)) return counts.get(entry.id) ?? null;
    if ((entry.size ?? 0) > maxPageCountBytes) return null;
    const pages = await inspectPages(entry.id);
    if (counts.size >= maxCached) counts.delete(counts.keys().next().value!);
    counts.set(entry.id, pages);
    return pages;
  };
  const inspectPages = async (id: string) => {
    try {
      const file = await library.read({ id });
      const result = file && file.bytes.byteLength <= maxPageCountBytes && await api.inspect({ bytes: file.bytes });
      return result && result.kind === 'ok' ? result.value.pageCount : null;
    } catch (error) {
      report?.({ operation: 'pdf.list', error });
      return null;
    }
  };
  const describe = async (entry: PdfLibraryEntry): Promise<PdfListEntry> => ({
    ...entry, pages: await count(entry), signing: await signing?.summary({ id: entry.id }) ?? { fields: 0, pending: 0 },
  });
  return {
    /** Newest first. One file is read at a time so a first listing of many PDFs stays light on memory. */
    list: async ({ query = '', include = () => true }: { query?: string | undefined; include?: (entry: PdfLibraryEntry) => boolean } = {}) => {
      const needle = query.trim().toLowerCase();
      const entries = (await library.list()).filter((entry) => include(entry) && entry.name.toLowerCase().includes(needle))
        .sort((a, b) => (b.created ?? '').localeCompare(a.created ?? ''));
      const described: PdfListEntry[] = [];
      for (const entry of entries) described.push(await describe(entry));
      return described;
    },
    describe,
  };
}

export type PdfCatalog = ReturnType<typeof createPdfCatalog>;

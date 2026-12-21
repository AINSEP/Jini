import { createHash } from 'node:crypto';
import type { OcrWord } from '../core/pdf-page-reader.js';
import type { PdfOcrOutcome, PdfOcrSkip, PdfOcrStarter, PdfPageReader, PdfRasterOpener } from '../core/pdf-page-reader.js';

export const pageImageLongEdge = 1600;
type Limits = { maxPages: number; timeoutMs: number; cachedPages: number };
const defaults: Limits = { maxPages: Number.MAX_SAFE_INTEGER, timeoutMs: 60_000, cachedPages: 200 };

function createWordCache(capacity: number) {
  const entries = new Map<string, OcrWord[]>();
  return {
    get(key: string) {
      const words = entries.get(key);
      if (words) { entries.delete(key); entries.set(key, words); }
      return words;
    },
    set(key: string, words: OcrWord[]) {
      entries.set(key, words);
      if (entries.size > capacity) entries.delete(entries.keys().next().value!);
    },
  };
}

type Deps = { openRaster: PdfRasterOpener; startOcr: PdfOcrStarter; cache: ReturnType<typeof createWordCache>; timeoutMs: number };

/** A worker or document that fails to close must not hide the pages already read. */
async function closeQuietly(close: () => Promise<unknown> | unknown) {
  try { await close(); }
  catch (error) { if (!(error instanceof Error)) throw error; }
}

async function recognizePage({ doc, reader, page, key, cache }: {
  doc: Awaited<ReturnType<PdfRasterOpener>>; reader: ReturnType<PdfOcrStarter>; page: number; key: string; cache: Deps['cache'];
}) {
  const lines = await reader.recognize(await doc.raster({ page }));
  const words = lines.flatMap((line) => line.words);
  cache.set(`${key}:${page}`, words);
  return { page, words };
}

async function recognizeBatch({ openRaster, startOcr, cache, timeoutMs }: Deps, { bytes, batch, key, signal, outcome }: {
  bytes: Uint8Array; batch: number[]; key: string; signal?: AbortSignal | undefined; outcome: PdfOcrOutcome;
}) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const doc = await openRaster({ bytes });
  const reader = startOcr({ signal: AbortSignal.any([timeout, ...(signal ? [signal] : [])]) });
  try {
    for (const page of batch) {
      signal?.throwIfAborted();
      if (timeout.aborted) { outcome.skipped.push({ page, reason: 'timeout' }); continue; }
      await recognizePage({ doc, reader, page, key, cache }).then(
        (read) => { outcome.pages.push(read); },
        (error: unknown) => {
          signal?.throwIfAborted();
          outcome.skipped.push({ page, reason: timeout.aborted || (error instanceof Error && error.name === 'TimeoutError') ? 'timeout' : 'failed' });
        });
    }
  } finally {
    await closeQuietly(() => reader.close());
    await closeQuietly(() => doc.close());
  }
}

async function readImage({ openRaster }: Pick<Deps, 'openRaster'>, { bytes, page, longEdge }: { bytes: Uint8Array; page: number; longEdge: number }) {
  const doc = await openRaster({ bytes });
  try {
    if (!Number.isInteger(page) || page < 1 || page > doc.pageCount) return { outOfRange: true as const, pageCount: doc.pageCount };
    const { bytes: png, width, height } = await doc.raster({ page, longEdge, format: 'png' });
    return { png, width, height, pageCount: doc.pageCount };
  } finally { await closeQuietly(() => doc.close()); }
}

export function createPdfPageReader({ openRaster, startOcr, limits }: {
  openRaster: PdfRasterOpener; startOcr: PdfOcrStarter; limits?: Partial<Limits>;
}): PdfPageReader {
  const { maxPages, timeoutMs, cachedPages } = { ...defaults, ...limits };
  const deps: Deps = { openRaster, startOcr, timeoutMs, cache: createWordCache(cachedPages) };
  return {
    image: ({ bytes, page, longEdge = pageImageLongEdge }) => readImage(deps, { bytes, page, longEdge }),
    ocr: async ({ bytes, pages, signal }) => {
      const key = createHash('sha256').update(bytes).digest('hex');
      const outcome: PdfOcrOutcome = { pages: [], skipped: [] };
      const todo: number[] = [];
      for (const page of [...new Set(pages)].sort((a, b) => a - b)) {
        const words = deps.cache.get(`${key}:${page}`);
        if (words) outcome.pages.push({ page, words });
        else todo.push(page);
      }
      outcome.skipped.push(...todo.slice(maxPages).map((page): PdfOcrSkip => ({ page, reason: 'limit' })));
      const batch = todo.slice(0, maxPages);
      if (batch.length) await recognizeBatch(deps, { bytes, batch, key, signal, outcome });
      outcome.pages.sort((a, b) => a.page - b.page);
      return outcome;
    },
  };
}

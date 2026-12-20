import { OfficeError } from '../core/errors.js';
import { PDFDocument } from 'pdf-lib';
import PptxGenJS from 'pptxgenjs';
import { slideSize, type SlideDeck } from '../slides.js';
import type { SlideFailure as DocumentFailure } from './slide-ports.js';
import type { OpenSlideCapture, PdfMerger, SlideCapture, SlideDocuments, SlideRenderer } from './slide-ports.js';

const pdfMerger: PdfMerger = async ({ title, pages }) => {
  const result = await PDFDocument.create();
  result.setTitle(title);
  for await (const bytes of pages) {
    const slide = await PDFDocument.load(bytes);
    const [page] = await result.copyPages(slide, [0]);
    // Match the native Slides export's page size without rasterizing Chromium's PDF.
    page!.scale(slideSize.width / page!.getWidth(), slideSize.height / page!.getHeight());
    result.addPage(page!);
  }
  return result.save();
};

function pngBase64(bytes: Uint8Array) {
  if (!bytes.length) throw new OfficeError('bad-format', 'Slide capture returned no image.');
  return Buffer.from(bytes).toString('base64');
}

async function* printPages(deck: SlideDeck, documents: SlideDocuments, page: SlideCapture) {
  for (const index of deck.slides.keys()) {
    await page.load(await documents(deck, index));
    yield await page.print();
  }
}

async function makePptx(deck: SlideDeck, documents: SlideDocuments, page: SlideCapture) {
  // Node ESM and the explicit TS loader expose the same package through different interop wrappers.
  const PowerPoint = (typeof PptxGenJS === 'function' ? PptxGenJS : (PptxGenJS as { default: unknown }).default) as typeof import('pptxgenjs').default;
  const result = new PowerPoint();
  result.layout = 'LAYOUT_16x9';
  result.title = deck.title;
  for (const [index, { content }] of deck.slides.entries()) {
    const slide = result.addSlide();
    await page.load(await documents(deck, index));
    const png = pngBase64((await page.captureScreenshot({})).bytes);
    slide.addImage({ data: `data:image/png;base64,${png}`, x: 0, y: 0, w: 10, h: 5.625, altText: content.title });
    if (content.notes) slide.addNotes(content.notes);
  }
  return new Uint8Array(await result.write({ outputType: 'nodebuffer', compression: true }) as Buffer);
}

function assertCaptureActive(signal?: AbortSignal) {
  if (signal?.aborted) throw new OfficeError('cancelled', 'Slide capture was cancelled.', { cause: signal.reason });
}

function captureFailure(error: unknown): OfficeError {
  return error instanceof OfficeError ? error : new OfficeError('io-failed', 'Could not render the slide.', { cause: error });
}

export function createSlideRenderer({ open, merge = pdfMerger, report }: {
  open: OpenSlideCapture; merge?: PdfMerger; report?: DocumentFailure;
}): SlideRenderer {
  const withPage = async <T>(scale: number, signal: AbortSignal | undefined, work: (page: SlideCapture) => Promise<T>) => {
    assertCaptureActive(signal);
    const page = await open({ scale, signal }).catch((error: unknown) => {
      assertCaptureActive(signal);
      throw captureFailure(error);
    });
    let closing: Promise<void> | undefined;
    // Cancellation and normal completion can race to close the same capture page.
    const close = () => closing ??= page.close().catch((error: unknown) => { report?.({ operation: 'deck.capture', error }); });
    const abort = () => { void close(); };
    signal?.addEventListener('abort', abort, { once: true });
    const check = async <R>(operation: () => Promise<R>) => {
      assertCaptureActive(signal);
      const value = await operation();
      assertCaptureActive(signal);
      return value;
    };
    try {
      return await check(() => work({
        load: (html) => check(() => page.load(html)),
        captureScreenshot: (...args) => check(() => page.captureScreenshot(...args)),
        print: () => check(() => page.print()),
        close,
      }));
    } catch (error) {
      assertCaptureActive(signal);
      throw captureFailure(error);
    } finally {
      signal?.removeEventListener('abort', abort);
      await close();
    }
  };
  return {
    capture: (html, signal) => withPage(1, signal, async (page) => {
      await page.load(html);
      return pngBase64((await page.captureScreenshot({})).bytes);
    }),
    render: (deck, documents, format, index, signal) =>
      withPage(format === 'pdf' ? 1 : 2, signal, async (page) => {
        if (format === 'pdf') return merge({ title: deck.title, pages: printPages(deck, documents, page) });
        if (format === 'pptx') return makePptx(deck, documents, page);
        await page.load(await documents(deck, index));
        const { bytes: png } = await page.captureScreenshot({});
        if (!png.length) throw new OfficeError('bad-format', 'Slide capture returned no image.');
        return png;
      }),
  };
}

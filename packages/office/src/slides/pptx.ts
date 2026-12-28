import { withinExportLimit } from './export-limit.js';
import { OfficeError } from '../core/errors.js';
import { PDFDocument } from 'pdf-lib';
import PptxGenJS from 'pptxgenjs';
import { slideSize, type SlideDeck } from '../slides.js';
import { type CaptureStep, defaultStepTimeoutMs, onSlide, SlideCaptureTimeout, stepLimit } from './capture-timeout.js';
import { addSlideText, writePptx } from './pptx-text.js';
import type { SlideFailure as DocumentFailure } from './slide-ports.js';
import type { OpenSlideCapture, PdfMerger, PrintSlidePdf, SlideCapture, SlideDocuments, SlideRenderOptions, SlideRenderer } from './slide-ports.js';
import type { SlideText } from './text-layer.js';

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

async function* printPages(deck: SlideDeck, documents: SlideDocuments, print: PrintSlidePdf, signal?: AbortSignal) {
  for (const index of deck.slides.keys()) {
    assertCaptureActive(signal);
    const html = await documents(deck, index);
    assertCaptureActive(signal);
    yield await onSlide(index + 1, () => print({ html }, { signal }));
  }
}

async function loadAndPrint({ page, html }: { page: SlideCapture; html: string }): Promise<Uint8Array> {
  await page.load(html);
  return page.print();
}

async function mergePrintedDeck({ deck, documents, print, merge, signal }: {
  deck: SlideDeck; documents: SlideDocuments; print: PrintSlidePdf; merge: PdfMerger; signal: AbortSignal | undefined;
}): Promise<Uint8Array> {
  try {
    assertCaptureActive(signal);
    const pdf = await merge({ title: deck.title, pages: printPages(deck, documents, print, signal) });
    assertCaptureActive(signal);
    return pdf;
  } catch (error) {
    assertCaptureActive(signal);
    throw captureFailure(error);
  }
}

/** Loads a slide ready for its picture. Text that could not be separated stays in that picture. */
async function loadSlide(html: string, page: SlideCapture, report?: DocumentFailure): Promise<SlideText> {
  await page.load(html);
  // A host that cannot separate text makes every slide a picture.
  if (!page.separateText) return { boxes: [], pictureText: true };
  try {
    return await page.separateText();
  } catch (error) {
    // The capture is closed, so this slide cannot fall back to a picture.
    if (error instanceof SlideCaptureTimeout) throw error;
    // Some of the text may already be hidden. A cancelled capture throws again here.
    await page.load(html);
    report?.({ operation: 'deck.pptx-text', error });
    return { boxes: [], pictureText: true };
  }
}

async function makePptx(deck: SlideDeck, documents: SlideDocuments, page: SlideCapture, { report, onPptxSummary }:
  SlideRenderOptions & { report?: DocumentFailure | undefined }) {
  // Node ESM and the explicit TS loader expose the same package through different interop wrappers.
  const PowerPoint = (typeof PptxGenJS === 'function' ? PptxGenJS : (PptxGenJS as { default: unknown }).default) as typeof import('pptxgenjs').default;
  const result = new PowerPoint();
  result.layout = 'LAYOUT_16x9';
  result.title = deck.title;
  const summary = { editableSlides: 0, pictureSlides: 0 };
  for (const [index, { content }] of deck.slides.entries()) {
    const slide = result.addSlide();
    const html = await documents(deck, index);
    const { boxes, pictureText, png } = await onSlide(index + 1, async () => {
      const text = await loadSlide(html, page, report);
      return { ...text, png: pngBase64((await page.captureScreenshot({})).bytes) };
    });
    slide.addImage({ data: `data:image/png;base64,${png}`, x: 0, y: 0, w: 10, h: 5.625, altText: content.title });
    addSlideText(slide, boxes);
    if (content.notes) slide.addNotes(content.notes);
    if (boxes.length) summary.editableSlides++;
    else if (pictureText) summary.pictureSlides++;
  }
  const bytes = await writePptx(result);
  onPptxSummary?.(summary);
  return bytes;
}

function assertCaptureActive(signal?: AbortSignal) {
  if (signal?.aborted) throw new OfficeError('cancelled', 'Slide capture was cancelled.', { cause: signal.reason });
}

function captureFailure(error: unknown): OfficeError {
  return error instanceof OfficeError ? error : new OfficeError('io-failed', 'Could not render the slide.', { cause: error });
}

function closePage(page: SlideCapture, report?: DocumentFailure) {
  return Promise.resolve().then(() => page.close()).catch((error: unknown) => {
    report?.({ operation: 'deck.capture', error });
  });
}

function openPage(open: OpenSlideCapture, scale: number, timeoutMs: number, signal?: AbortSignal, report?: DocumentFailure) {
  const deadline = new AbortController();
  const active = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  const limit = stepLimit(timeoutMs, async () => deadline.abort());
  return limit('open', async () => {
    const page = await open({ scale, signal: active });
    // Hosts can return a capture after the caller has already received the deadline error.
    if (deadline.signal.aborted) void closePage(page, report);
    return page;
  });
}

function boundedCapture(page: SlideCapture, close: SlideCapture['close'], timeoutMs: number, signal?: AbortSignal): SlideCapture {
  const limit = stepLimit(timeoutMs, close);
  const check = async <T>(step: CaptureStep, work: () => Promise<T>) => {
    assertCaptureActive(signal);
    const value = await limit(step, work);
    assertCaptureActive(signal);
    return value;
  };
  const separateText = page.separateText && (() => check('read-text', () => page.separateText!()));
  return {
    load: (html) => check('load', () => page.load(html)),
    captureScreenshot: (...args) => check('screenshot', () => page.captureScreenshot(...args)),
    print: () => check('print', () => page.print()),
    ...(separateText && { separateText }),
    close,
  };
}

export function createSlideRenderer({ open, merge = pdfMerger, report, maxExportBytes, printPdfPage, timeoutMs = defaultStepTimeoutMs }: {
  open: OpenSlideCapture; merge?: PdfMerger; report?: DocumentFailure;
  /** Optional native printer. Without it, PDF export uses the configured browser capture. */
  printPdfPage?: PrintSlidePdf | undefined;
  /** The largest file `render` hands back; defaults to 64 MiB. */
  maxExportBytes?: number | undefined;
  /** The longest open, load, screenshot, print or text read may take, in milliseconds. */
  timeoutMs?: number;
}): SlideRenderer {
  const withPage = async <T>(scale: number, signal: AbortSignal | undefined, work: (page: SlideCapture) => Promise<T>) => {
    assertCaptureActive(signal);
    const page = await openPage(open, scale, timeoutMs, signal, report).catch((error: unknown) => {
      assertCaptureActive(signal);
      throw captureFailure(error);
    });
    let closing: Promise<void> | undefined;
    // Cancellation and normal completion can race to close the same capture page.
    const close = () => closing ??= closePage(page, report);
    let timedOut = false;
    const abort = () => { void close(); };
    signal?.addEventListener('abort', abort, { once: true });
    try {
      assertCaptureActive(signal);
      const value = await work(boundedCapture(page, close, timeoutMs, signal));
      assertCaptureActive(signal);
      return value;
    } catch (error) {
      timedOut = error instanceof SlideCaptureTimeout;
      assertCaptureActive(signal);
      throw captureFailure(error);
    } finally {
      signal?.removeEventListener('abort', abort);
      const cleanup = close();
      // Cleanup still starts, but an unresponsive host must not delay the timeout.
      if (!timedOut) await cleanup;
    }
  };
  return {
    capture: (html, signal) => withPage(1, signal, async (page) => {
      await page.load(html);
      return pngBase64((await page.captureScreenshot({})).bytes);
    }),
    render: async (deck, documents, format, index, signal, options) => {
      const render = format === 'pdf' && printPdfPage
        ? mergePrintedDeck({ deck, documents, print: printPdfPage, merge, signal })
        : withPage(format === 'pdf' ? 1 : 2, signal, async (page) => {
          // Browser PDF exports keep one capture for the entire deck.
          if (format === 'pdf') return merge({ title: deck.title, pages: printPages(deck, documents, ({ html }) => loadAndPrint({ page, html }), signal) });
          if (format === 'pptx') return makePptx(deck, documents, page, { ...options, report });
          const html = await documents(deck, index);
          const { bytes: png } = await onSlide(index + 1, async () => {
            await page.load(html);
            return page.captureScreenshot({});
          });
          if (!png.length) throw new OfficeError('bad-format', 'Slide capture returned no image.');
          return png;
        });
      return withinExportLimit(await render, format, maxExportBytes);
    },
  };
}

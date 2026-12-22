import type { SlideText } from './text-layer.js';
import type { ChartData, ChartSource, DeckExportFormat, SlideContent, SlideDeck } from '../slides.js';
import type { CapturePageScreenshot, PageScreenshotCapture } from '@jini-ai/core/contracts/site/agentic-dom';
export type SlideAssets = {
  chart(source: ChartSource): Promise<ChartData>;
  image(reference: string, variant?: 'thumbnail'): Promise<Uint8Array>;
};
export type SlideDocuments = (deck: SlideDeck, index: number, draft?: SlideContent) => Promise<string>;
export type SlideCapture = {
  load(html: string): Promise<void>;
  captureScreenshot(...args: Parameters<CapturePageScreenshot>): Promise<Extract<PageScreenshotCapture, { bytes: Uint8Array }>>;
  print(): Promise<Uint8Array>;
  /** Returns the loaded slide's text and hides exactly that text, for the next screenshot. */
  separateText?(): Promise<SlideText>;
  close(): Promise<void>;
};
export type OpenSlideCapture = (input: { scale: number; signal?: AbortSignal | undefined }) => Promise<SlideCapture>;
export type PdfMerger = (input: { title: string; pages: AsyncIterable<Uint8Array> }) => Promise<Uint8Array>;
/** Slides with no text at all count in neither number. */
export type PptxSummary = { editableSlides: number; pictureSlides: number };
export type SlideRenderOptions = { onPptxSummary?: (summary: PptxSummary) => void };
export type SlideRenderer = {
  capture(html: string, signal?: AbortSignal | undefined): Promise<string>;
  render(deck: SlideDeck, documents: SlideDocuments, format: DeckExportFormat, index: number, signal?: AbortSignal | undefined,
    options?: SlideRenderOptions): Promise<Uint8Array>;
};

export type SlideFailure = (failure: { operation: string; error: unknown }) => void;

import type { SlideText } from './text-layer.js';
import type { CommandCaller } from './tool-contract.js';
import type { ChartData, ChartSource, DeckExportFormat, SlideContent, SlideDeck } from '../slides.js';
import type { CapturePageScreenshot, PageScreenshotCapture } from '@jini-ai/core/contracts/site/agentic-dom';
export type SlideReferenceKind = 'image' | 'chart';
export type SlideAssets = {
  chart(source: ChartSource, caller?: CommandCaller): Promise<ChartData>;
  image(reference: string, variant?: 'thumbnail'): Promise<Uint8Array>;
  /**
   * Throw to stop a caller other than the person from putting this Library reference into a deck,
   * for example a file that was not shared with the chat. It must be synchronous.
   * Without it, such a caller can put any Library image or spreadsheet the host can read into a slide,
   * and so read it through the preview or an export.
   */
  authorize?(reference: string, kind: SlideReferenceKind, caller: CommandCaller): void;
};
/**
 * `editable` marks the slide's own text so the editor can write typing back, and `boxes` with it marks each
 * element so the editor can move and resize it. A renderer that ignores them shows a slide without those.
 */
export type SlideDocuments = (deck: SlideDeck, index: number, draft?: SlideContent, options?: { editable?: boolean; boxes?: boolean }) => Promise<string>;
export type SlideCapture = {
  load(html: string): Promise<void>;
  captureScreenshot(...args: Parameters<CapturePageScreenshot>): Promise<Extract<PageScreenshotCapture, { bytes: Uint8Array }>>;
  print(): Promise<Uint8Array>;
  /** Returns the loaded slide's text and hides exactly that text, for the next screenshot. */
  separateText?(): Promise<SlideText>;
  close(): Promise<void>;
};
export type OpenSlideCapture = (input: { scale: number; signal?: AbortSignal | undefined }) => Promise<SlideCapture>;
export type PrintSlidePdf = (required: { html: string }, options?: { signal?: AbortSignal | undefined }) => Promise<Uint8Array>;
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

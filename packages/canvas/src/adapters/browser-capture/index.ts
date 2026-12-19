import rasterize from 'html2canvas-pro';
import { ToolInputError } from '@jini-ai/core';
import { MAX_PAGE_SCREENSHOT_BYTES, type CapturePageScreenshot, type PageScreenshotInput } from '@jini-ai/core/contracts/site/agentic-dom';
import { captureDeadline, type CaptureDeadline } from './deadline.js';
import { keepEmbeddedCloneImages, keepEmbeddedImageSources } from './embedded-images.js';
import { createCaptureFrame, loadCaptureFrame, type CaptureViewport } from './frame.js';
import { captureGeometry, type BrowserCaptureGeometry } from './geometry.js';
import { serializeCaptureSvg, type SerializeCaptureSvgInput } from './svg.js';

export type { BrowserCaptureGeometry } from './geometry.js';
export {
  createBrowserInspect, DEFAULT_INSPECT_STYLES,
  type BrowserInspectEnvironment, type BrowserInspectLimits, type BrowserInspectSource,
} from './inspect.js';
export {
  createBrowserLayout,
  type BrowserLayoutEnvironment, type BrowserLayoutLimits, type BrowserLayoutSource,
} from './layout.js';
export { serializeCaptureSvg, type SerializeCaptureSvgInput };
export { createBrowserLint, contrastRatio, type BrowserLintEnvironment, type BrowserLintLimits, type BrowserLintScreen } from './contrast.js';

interface CaptureOptions {
  readonly signal?: AbortSignal;
}

export interface BrowserCaptureSource {
  /** Authorized, script-free HTML at one exact revision. Inline host-resolved images and fonts as data URLs. */
  readonly html: string;
  readonly viewport: CaptureViewport;
  readonly assertCurrent: (options: { signal: AbortSignal }) => boolean | Promise<boolean>;
}

export interface BrowserCaptureLimits {
  readonly timeoutMs?: number;
  readonly maxDimension?: number;
  readonly maxPixels?: number;
  readonly maxBytes?: number;
}

export interface BrowserCaptureEnvironment {
  readonly document: Document;
}

export interface BrowserCaptureScreenshotEnvironment extends BrowserCaptureEnvironment {
  readonly resolveDocument: (required: PageScreenshotInput, options: { signal: AbortSignal }) => Promise<BrowserCaptureSource>;
}

export interface BrowserCaptureRequest extends PageScreenshotInput {
  readonly source: BrowserCaptureSource;
  readonly scale?: 1 | 2;
}

export interface BrowserCaptureResult {
  readonly bytes: Uint8Array;
  readonly mime: 'image/png';
  readonly width: number;
  readonly height: number;
  /** Coordinates refer to the top-left document origin in CSS pixels, even with a higher raster scale. */
  readonly geometry: BrowserCaptureGeometry;
}

export type BrowserCapture = (required: BrowserCaptureRequest, optional?: CaptureOptions) => Promise<BrowserCaptureResult>;

export interface BrowserCaptureSvgResult {
  readonly bytes: Uint8Array;
  readonly mime: 'image/svg+xml';
  readonly width: number;
  readonly height: number;
  readonly geometry: BrowserCaptureGeometry;
}

export type BrowserCaptureSvg = (required: BrowserCaptureRequest, optional?: CaptureOptions) => Promise<BrowserCaptureSvgResult>;

const MAX_SOURCE_LENGTH = 4_000_000;
const MAX_VIEWPORT_DIMENSION = 4096;
const limits = { timeoutMs: 15_000, maxDimension: 8192, maxPixels: 16_000_000, maxBytes: MAX_PAGE_SCREENSHOT_BYTES };

function boundedInteger(value: number | undefined, maximum: number): number {
  if (value === undefined) return maximum;
  if (!Number.isSafeInteger(value) || value < 1) throw new ToolInputError({ message: 'Capture limits must be positive integers.' });
  return Math.min(value, maximum);
}

function captureLimits(options: BrowserCaptureLimits): Required<BrowserCaptureLimits> {
  return {
    timeoutMs: boundedInteger(options.timeoutMs, limits.timeoutMs),
    maxDimension: boundedInteger(options.maxDimension, limits.maxDimension),
    maxPixels: boundedInteger(options.maxPixels, limits.maxPixels),
    maxBytes: boundedInteger(options.maxBytes, limits.maxBytes),
  };
}

function validViewportSide(side: number): boolean {
  return Number.isInteger(side) && side >= 1 && side <= MAX_VIEWPORT_DIMENSION;
}

function validateRequest({ source: { viewport, html }, fullPage, handle, scale }: BrowserCaptureRequest): void {
  if (fullPage && handle !== undefined) throw new ToolInputError({ message: 'Capture the full page or a published element, not both.' });
  if (!validViewportSide(viewport.width) || !validViewportSide(viewport.height)) {
    throw new ToolInputError({ message: 'Capture viewport sides must be whole CSS pixels between 1 and 4096.' });
  }
  if (html.length > MAX_SOURCE_LENGTH) throw new ToolInputError({ message: 'The offline capture document exceeds the HTML size budget.' });
  if (scale !== undefined && scale !== 1 && scale !== 2) throw new ToolInputError({ message: 'Capture scale must be 1 or 2.' });
}

async function assertCurrent(source: BrowserCaptureSource, deadline: CaptureDeadline): Promise<void> {
  deadline.check();
  const current = await deadline.wait(Promise.resolve(source.assertCurrent({ signal: deadline.signal })));
  if (!current) throw new ToolInputError({ message: 'The document changed during capture. Reload the current revision to capture it.' });
  deadline.check();
}

function pngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new ToolInputError({ message: 'The captured region could not be encoded as a PNG.' }));
    }, 'image/png');
  });
}

async function rasterDocument({ doc, viewport, geometry, deadline, budgets }: {
  doc: Document;
  viewport: CaptureViewport;
  geometry: BrowserCaptureGeometry;
  deadline: CaptureDeadline;
  budgets: Required<BrowserCaptureLimits>;
}): Promise<Uint8Array> {
  const { x, y, width, height, scale } = geometry;
  deadline.check();
  const canvas = await deadline.wait(rasterize(doc.documentElement, {
    x, y, width, height, scale, windowWidth: viewport.width, windowHeight: viewport.height,
    scrollX: 0, scrollY: 0, logging: false, useCORS: false, allowTaint: false, imageTimeout: budgets.timeoutMs,
    onclone: (clone) => { deadline.check(); keepEmbeddedCloneImages(clone); },
  }));
  if (canvas.width !== width * scale || canvas.height !== height * scale) {
    throw new ToolInputError({ message: 'The PNG dimensions did not match the requested capture area.' });
  }
  deadline.check();
  const blob = await deadline.wait(pngBlob(canvas));
  if (blob.size < 1 || blob.size > budgets.maxBytes) {
    throw new ToolInputError({ message: 'The PNG did not fit the byte budget. Capture a smaller region.' });
  }
  return new Uint8Array(await deadline.wait(blob.arrayBuffer()));
}

async function capturePinned({ document, request, deadline, budgets, allowTruncation }: BrowserCaptureEnvironment & {
  request: BrowserCaptureRequest;
  deadline: CaptureDeadline;
  budgets: Required<BrowserCaptureLimits>;
  allowTruncation: boolean;
}): Promise<BrowserCaptureResult> {
  validateRequest(request);
  const { source, scale = 1 } = request;
  const { viewport, html } = source;
  await assertCurrent(source, deadline);
  const frame = createCaptureFrame({ document, viewport, html });
  try {
    const doc = await loadCaptureFrame({ body: document.body, frame, deadline });
    await deadline.wait(doc.fonts?.ready ?? Promise.resolve());
    keepEmbeddedImageSources(doc);
    const geometry = captureGeometry({ doc, viewport, request, scale, ...budgets });
    // The screenshot port cannot report a clipped document, unlike the markup capture result.
    if (!allowTruncation && geometry.truncated) throw new ToolInputError({ message: 'This screenshot exceeds the dimension budget. Capture a smaller region.' });
    const bytes = await rasterDocument({ doc, viewport, geometry, deadline, budgets });
    await assertCurrent(source, deadline);
    return { bytes, mime: 'image/png', width: geometry.width * scale, height: geometry.height * scale, geometry };
  } finally {
    // Removing the source frame also removes any nested raster clone left behind on cancellation.
    frame.remove();
  }
}

/** Render an authorized revision to PNG with CSS-pixel geometry for annotation. */
export function createBrowserCapture({ document }: BrowserCaptureEnvironment, options: BrowserCaptureLimits = {}): BrowserCapture {
  const budgets = captureLimits(options);
  return async (request, optional = {}) => {
    const deadline = captureDeadline(budgets.timeoutMs, optional);
    try { return await capturePinned({ document, request, deadline, budgets, allowTruncation: true }); }
    finally { deadline.dispose(); }
  };
}

async function captureSvgPinned({ document, request, deadline, budgets }: BrowserCaptureEnvironment & {
  request: BrowserCaptureRequest;
  deadline: CaptureDeadline;
  budgets: Required<BrowserCaptureLimits>;
}): Promise<BrowserCaptureSvgResult> {
  validateRequest(request);
  if (request.scale !== undefined && request.scale !== 1) {
    throw new ToolInputError({ message: 'SVG capture is resolution independent. Omit the raster scale.' });
  }
  const { source } = request;
  const { viewport, html } = source;
  await assertCurrent(source, deadline);
  const frame = createCaptureFrame({ document, viewport, html });
  try {
    const doc = await loadCaptureFrame({ body: document.body, frame, deadline });
    await deadline.wait(doc.fonts?.ready ?? Promise.resolve());
    // The clone keeps its inline images but loses every remote source and computed image URL.
    keepEmbeddedCloneImages(doc);
    const geometry = captureGeometry({ doc, viewport, request, scale: 1, ...budgets });
    deadline.check();
    const bytes = serializeCaptureSvg({ doc, viewport, geometry });
    if (bytes.length < 1 || bytes.length > budgets.maxBytes) {
      throw new ToolInputError({ message: 'The SVG did not fit the byte budget. Capture a smaller region.' });
    }
    await assertCurrent(source, deadline);
    return { bytes, mime: 'image/svg+xml', width: geometry.width, height: geometry.height, geometry };
  } finally {
    frame.remove();
  }
}

/** Render an authorized revision to a vector SVG document with the same CSS-pixel geometry as PNG capture. */
export function createBrowserCaptureSvg({ document }: BrowserCaptureEnvironment, options: BrowserCaptureLimits = {}): BrowserCaptureSvg {
  const budgets = captureLimits(options);
  return async (request, optional = {}) => {
    const deadline = captureDeadline(budgets.timeoutMs, optional);
    try { return await captureSvgPinned({ document, request, deadline, budgets }); }
    finally { deadline.dispose(); }
  };
}

/** Bind the existing page.screenshot port. The host alone resolves the authorized document and revision. */
export function createBrowserCaptureScreenshot(
  { document, resolveDocument }: BrowserCaptureScreenshotEnvironment,
  options: BrowserCaptureLimits = {},
): CapturePageScreenshot {
  const budgets = captureLimits(options);
  return async (input, optional = {}) => {
    const deadline = captureDeadline(budgets.timeoutMs, optional);
    try {
      deadline.check();
      const source = await deadline.wait(resolveDocument(input, { signal: deadline.signal }));
      const request = { ...input, source };
      const { bytes, mime, width, height } = await capturePinned({ document, request, deadline, budgets, allowTruncation: false });
      return { bytes, mime, width, height };
    } finally { deadline.dispose(); }
  };
}

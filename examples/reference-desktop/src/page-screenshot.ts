import { ToolInputError } from '@jini-ai/core';
import type { PageScreenshotCapture } from '@jini-ai/core/contracts/site/agentic-dom';

const MAX_CAPTURE_EDGE = 8_192;
const MAX_CAPTURE_PIXELS = 4_000_000;
// Base64 plus the frontend response envelope must fit the playground daemon's 100 KiB JSON parser.
const MAX_DESKTOP_IMAGE_BYTES = 72_000;
const MAX_ENCODED_PIXELS = 1_000_000;

interface Rect { x: number; y: number; width: number; height: number }
interface CaptureImage {
  getSize(): { width: number; height: number };
  resize(options: { width: number; height: number }): CaptureImage;
  toJPEG(quality: number): Buffer;
}
export interface DesktopScreenshotSurface {
  capturePage(rect?: Rect): Promise<CaptureImage>;
  debugger: {
    isAttached(): boolean;
    attach(version?: string): void;
    detach(): void;
    sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>;
  };
}
type DecodeImage = (data: Buffer) => CaptureImage;

function parseRect({ raw }: { raw: unknown }): Rect {
  const { x, y, width, height } = (raw ?? {}) as Partial<Rect>;
  if (![x, y, width, height].every(value => Number.isSafeInteger(value))) {
    throw new ToolInputError({ message: 'Use integer coordinates for the visible capture rectangle.' });
  }
  if (x! < 0 || y! < 0 || width! < 1 || height! < 1 || width! * height! > MAX_CAPTURE_PIXELS) {
    throw new ToolInputError({ message: 'The capture rectangle is outside the supported viewport size.' });
  }
  return { x: x!, y: y!, width: width!, height: height! };
}

function captureRequest({ input }: { input: unknown }): { rect?: Rect; fullPage?: true } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ToolInputError({ message: 'Request the viewport, a visible capture rectangle, or the full page.' });
  }
  const { rect, fullPage } = input as { rect?: unknown; fullPage?: unknown };
  if (rect !== undefined && fullPage === undefined) return { rect: parseRect({ raw: rect }) };
  if (rect === undefined && fullPage === true) return { fullPage };
  if (rect === undefined && fullPage === undefined) return {};
  throw new ToolInputError({ message: 'Choose one screenshot scope: viewport, rectangle, or full page.' });
}

function fullPageClip({ layout }: { layout: unknown }): Rect & { scale: number } {
  const { width, height } = (layout as { cssContentSize: { width: number; height: number } }).cssContentSize;
  if (![width, height].every(value => Number.isFinite(value) && value > 0)) {
    throw new ToolInputError({ message: 'The desktop renderer did not supply a valid page size. Capture the viewport instead.' });
  }
  const scale = Math.min(1, MAX_CAPTURE_EDGE / Math.max(width, height), Math.sqrt(MAX_ENCODED_PIXELS / (width * height)));
  return { x: 0, y: 0, width, height, scale };
}

async function captureFullPage(
  { sender, decode }: { sender: DesktopScreenshotSurface; decode: DecodeImage },
): Promise<CaptureImage> {
  const transport = sender.debugger;
  if (transport.isAttached()) throw new ToolInputError({ message: 'Full-page capture is unavailable while the renderer debugger is in use. Capture the viewport instead.' });
  // Capturing beyond the viewport via the native compositor avoids scrolling or resizing the app.
  transport.attach('1.3');
  try {
    const layout = await transport.sendCommand('Page.getLayoutMetrics');
    const clip = fullPageClip({ layout });
    const result = await transport.sendCommand('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true, clip,
    }) as { data: string };
    return decode(Buffer.from(result.data, 'base64'));
  } finally {
    transport.detach();
  }
}

function fitImage({ image }: { image: CaptureImage }): CaptureImage {
  const { width, height } = image.getSize();
  if (width * height <= MAX_ENCODED_PIXELS) return image;
  const scale = Math.sqrt(MAX_ENCODED_PIXELS / (width * height));
  return image.resize({ width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) });
}

export async function captureDesktopScreenshot(
  { sender, decode, input }: { sender: DesktopScreenshotSurface; decode: DecodeImage; input: unknown },
): Promise<PageScreenshotCapture> {
  const request = captureRequest({ input });
  const captured = request.fullPage ? await captureFullPage({ sender, decode }) : await sender.capturePage(request.rect);
  const image = fitImage({ image: captured });
  const { width, height } = image.getSize();
  const bytes = image.toJPEG(60);
  if (!width || !height || !bytes.byteLength) {
    throw new ToolInputError({ message: 'The desktop renderer returned an empty capture. Keep the target window visible and try again.' });
  }
  if (bytes.byteLength > MAX_DESKTOP_IMAGE_BYTES) {
    throw new ToolInputError({ message: 'The screenshot exceeds the size budget. Capture a smaller visible region.' });
  }
  return { mime: 'image/jpeg', width, height, bytes: Uint8Array.from(bytes) };
}

import { ToolInputError } from '@jini-ai/core';
import { MAX_PAGE_SCREENSHOT_BYTES, type PageScreenshotCapture, type PageScreenshotInput, type PageScreenshotPorts } from '@jini-ai/core/contracts/site/agentic-dom';
import type { ToolResultContentBlock } from '@jini-ai/core/contracts/tool-result-block';
import type { PageDriver } from './page-driver.js';
import { requireHandle } from './page-interactions.js';

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

type PageImageResult = { readonly content: readonly ToolResultContentBlock[] };

function encodeThreeBytes({ bytes, offset }: { bytes: Uint8Array; offset: number }): string {
  const a = bytes[offset]!;
  const b = bytes[offset + 1] ?? 0;
  const c = bytes[offset + 2] ?? 0;
  const encode = (index: number): string => BASE64_ALPHABET.charAt(index);
  const head = encode(a >> 2) + encode(((a & 3) << 4) | (b >> 4));
  const middle = offset + 1 < bytes.length ? encode(((b & 15) << 2) | (c >> 6)) : '=';
  const tail = offset + 2 < bytes.length ? encode(c & 63) : '=';
  return head + middle + tail;
}

function encodeCapture({ bytes }: { bytes: Uint8Array }): string {
  const native = bytes as Uint8Array & { toBase64?: () => string };
  if (native.toBase64) return native.toBase64();
  // Core has no browser or Node globals. Older hosts can still deliver standard image blocks.
  let data = '';
  for (let offset = 0; offset < bytes.length; offset += 3) data += encodeThreeBytes({ bytes, offset });
  return data;
}

async function validateCaptureTarget({ driver, handle }: { driver: PageDriver; handle: string }): Promise<void> {
  const matches = (await driver.findElements({}, { query: handle })).filter(element => element.handle === handle);
  if (matches.length === 0) throw new ToolInputError({ message: `no element published as "${handle}" on this page` });
  if (matches.length > 1) throw new ToolInputError({ message: `more than one element is published as "${handle}" on this page` });
}

async function captureBytes(
  { capture }: { capture: PageScreenshotCapture },
  options: PageScreenshotPorts & { signal?: AbortSignal } = {},
): Promise<Uint8Array> {
  const { resolveScreenshot, signal } = options;
  const bytes = capture.bytes ?? await resolveScreenshot?.({ ref: capture.ref! }, signal ? { signal } : {});
  options.signal?.throwIfAborted();
  if (!bytes?.byteLength) throw new ToolInputError({ message: 'The host supplied no readable screenshot image. Capture the visible viewport instead.' });
  if (bytes.byteLength > MAX_PAGE_SCREENSHOT_BYTES) {
    throw new ToolInputError({ message: 'The screenshot exceeds the size budget. Capture a smaller visible region.' });
  }
  return bytes;
}

function screenshotInput({ input }: { input: Record<string, unknown> }): PageScreenshotInput {
  const fullPage = input.fullPage === true;
  if (input.handle === undefined) return fullPage ? { fullPage } : {};
  if (fullPage) throw new ToolInputError({ message: 'Use either a published handle or fullPage for a screenshot, not both' });
  return { handle: requireHandle({ input }) };
}

function captureDescription({ input, capture }: { input: PageScreenshotInput; capture: PageScreenshotCapture }): string {
  const target = input.handle ? `the visible portion of "${input.handle}"` : input.fullPage ? 'the full page' : 'the viewport';
  return `Captured ${target} (${capture.width} × ${capture.height}).`;
}

export async function capturePageImage(
  { driver, input }: { driver: PageDriver; input: Record<string, unknown> },
  options: PageScreenshotPorts & { signal?: AbortSignal } = {},
): Promise<PageImageResult> {
  const { captureScreenshot, signal } = options;
  signal?.throwIfAborted();
  if (!captureScreenshot) throw new ToolInputError({ message: 'This page does not offer page.screenshot' });
  const request = screenshotInput({ input });
  if (request.handle !== undefined) await validateCaptureTarget({ driver, handle: request.handle });
  signal?.throwIfAborted();
  const capture = await captureScreenshot(request, signal ? { signal } : {});
  signal?.throwIfAborted();
  const bytes = await captureBytes({ capture }, options);
  return { content: [
    { type: 'text', text: captureDescription({ input: request, capture }) },
    { type: 'image', mimeType: capture.mime, data: encodeCapture({ bytes }) },
  ] };
}

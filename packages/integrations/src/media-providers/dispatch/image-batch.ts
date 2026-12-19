import { withRequestInit } from './openai-compatible.js';
import { MediaProviderError } from './provider-error.js';
import { assertAndFetchExternalAsset } from './ssrf-guard.js';
import type { RenderContext } from './types.js';

export const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
export const MAX_IMAGE_RESPONSE_BYTES = 90 * 1024 * 1024;

export function imageCount(count = 1): number {
  if (!Number.isInteger(count) || count < 1 || count > 4) {
    throw new MediaProviderError('invalid_request', 'Image count must be an integer from 1 to 4.');
  }
  return count;
}

const EXACT_IMAGE_SIZES: readonly string[] = ['1024x1024', '1536x1024', '1024x1536'];

export function imageSize(size: string | undefined, fallback: string): string {
  // Preserve the existing model-specific aspect mapping when callers omit an exact size.
  if (size === undefined) return fallback;
  if (!EXACT_IMAGE_SIZES.includes(size)) {
    throw new MediaProviderError('invalid_request', 'Image size must be 1024x1024, 1536x1024, or 1024x1536.');
  }
  return size;
}

export function imageMultipart(fields: Record<string, unknown>, dataUrl: string): FormData {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/u.exec(dataUrl);
  if (!match) throw new MediaProviderError('invalid_request', 'Image edits require a base64 PNG, JPEG, or WebP reference.');
  const [, mime, payload] = match as unknown as [string, string, string];
  // Check the encoded length before allocating decoded bytes.
  if (payload.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) {
    throw new MediaProviderError('size_limit', 'Image edit reference exceeds the 16 MiB limit.');
  }
  const bytes = Buffer.from(payload, 'base64');
  if (bytes.length > MAX_IMAGE_BYTES) throw new MediaProviderError('size_limit', 'Image edit reference exceeds the 16 MiB limit.');
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    // Optional values such as a seed must be absent from the multipart body when omitted.
    if (value !== undefined) form.set(key, String(value));
  }
  form.set('image', new Blob([bytes], { type: mime }), 'reference.' + mime.slice(6));
  return form;
}

export async function readBoundedMedia(response: Response, maxBytes: number, label: string): Promise<Buffer> {
  if (!response.body) throw new MediaProviderError('invalid_response', label + ' returned an empty body.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return Buffer.concat(chunks, bytes);
      bytes += chunk.value.byteLength;
      // Count decoded bytes because Content-Length can be absent or describe compressed bytes.
      if (bytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new MediaProviderError('size_limit', label + ' exceeded the size limit.');
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
}

export async function readProviderJson(response: Response, provider: string, maxBytes: number, statusTag = provider): Promise<unknown> {
  const text = (await readBoundedMedia(response, maxBytes, provider + ' response')).toString();
  if (!response.ok) throw new MediaProviderError('provider_http', statusTag + ' ' + response.status + ': ' + text.slice(0, 240));
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new MediaProviderError('invalid_response', provider + ' non-JSON response: ' + text.slice(0, 200), undefined, { cause });
  }
}

interface ImageEntry { readonly b64_json?: unknown; readonly url?: unknown }

export async function readImageBatch(
  { resp, ctx, count, provider, statusTag }: { resp: Response; ctx: RenderContext; count: number; provider: string; statusTag?: string },
  validateUrl?: (url: string) => void,
): Promise<Buffer[]> {
  const parsed = await readProviderJson(resp, provider, MAX_IMAGE_RESPONSE_BYTES, statusTag) as { data?: ImageEntry[] } | null;
  const data = parsed?.data;
  if (!Array.isArray(data) || !data.length) throw new MediaProviderError('invalid_response', provider + ' response had no data[0]');
  // A short or oversized batch would otherwise silently disagree with the paid request.
  if (data.length !== count) throw new MediaProviderError('invalid_response', provider + ' returned a different number of images than requested.');
  const images: Buffer[] = [];
  for (const entry of data) images.push(await readImageEntry(entry, ctx, provider, validateUrl));
  return images;
}

async function readImageEntry(entry: ImageEntry | null, ctx: RenderContext, provider: string, validateUrl?: (url: string) => void): Promise<Buffer> {
  if (typeof entry?.b64_json === 'string' && entry.b64_json) {
    if (Buffer.byteLength(entry.b64_json, 'base64') > MAX_IMAGE_BYTES) {
      throw new MediaProviderError('size_limit', provider + ' image exceeded the size limit.');
    }
    return Buffer.from(entry.b64_json, 'base64');
  }
  if (typeof entry?.url !== 'string' || !entry.url) {
    throw new MediaProviderError('invalid_response', provider + ' response had neither b64_json nor url');
  }
  validateUrl?.(entry.url);
  return downloadImage(entry.url, ctx, provider);
}

async function downloadImage(url: string, ctx: RenderContext, provider: string): Promise<Buffer> {
  try {
    const response = await assertAndFetchExternalAsset({ url }, {
      ...ctx, init: withRequestInit(ctx), maxResponseBytes: MAX_IMAGE_BYTES,
    });
    if (!response.ok) throw new MediaProviderError('provider_http', provider + ' image fetch ' + response.status);
    return await readBoundedMedia(response, MAX_IMAGE_BYTES, provider + ' image download');
  } catch (cause) {
    if (cause instanceof MediaProviderError) throw cause;
    throw new MediaProviderError('download_failed', provider + ' image download failed: ' + String(cause), undefined, { cause });
  }
}

import { parseHTML } from 'linkedom';
import { OfficeError } from '../core/errors.js';
import type { OfficeFile } from '../export.js';
import { documentImageId } from './asset-ref.js';
import { cleanDocument } from './transforms.js';

export const docxMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export interface DocHtmlWriter {
  write(input: { document: { title: string; html: string }; limits: Record<string, never> },
    options: { signal: AbortSignal | undefined }): Promise<{ mime: string; bytes: Uint8Array }>;
}

export type DocRenderSource = {
  html: string;
  title: string;
  loadImage?: (id: string) => Promise<string | undefined>;
  signal?: AbortSignal;
};

const raster = /^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/iu;

export async function resolveDocumentImages({ html, loadImage, signal }: DocRenderSource) {
  const { document } = parseHTML('<html><body></body></html>');
  document.body.innerHTML = cleanDocument(html);
  for (const node of document.body.querySelectorAll('span[data-library-image]')) {
    signal?.throwIfAborted();
    const id = documentImageId(node.getAttribute('data-library-image'));
    const alt = node.getAttribute('aria-label') ?? '';
    const src = id && await loadImage?.(id);
    // Preserve the accessible label when a referenced asset is unavailable.
    if (!src || !raster.test(src)) { node.replaceWith(alt); continue; }
    const image = document.createElement('img');
    image.src = src;
    image.alt = alt;
    const width = node.getAttribute('data-width');
    if (width && /^\d{1,4}$/u.test(width)) image.setAttribute('width', width);
    node.replaceWith(image);
  }
  return document.body.innerHTML;
}

export function renderedFile(title: string, extension: string, mimeType: string, bytes: Uint8Array): OfficeFile {
  const name = title.replace(/[\\/\x00-\x1f]/gu, '_').trim() || 'Document';
  return { name: name + '.' + extension, mimeType, bytes };
}

export async function runFormat<T>(
  signal: AbortSignal | undefined, code: 'bad-format' | 'io-failed', message: string, run: () => Promise<T>,
): Promise<T> {
  try {
    signal?.throwIfAborted();
    const result = await run();
    signal?.throwIfAborted();
    return result;
  } catch (cause) {
    // An aborted transport or worker may reject with its own implementation-specific error.
    if (signal?.aborted) throw new OfficeError('cancelled', 'The document operation was cancelled.', { cause });
    if (cause instanceof OfficeError) throw cause;
    throw new OfficeError(code, message, { cause });
  }
}

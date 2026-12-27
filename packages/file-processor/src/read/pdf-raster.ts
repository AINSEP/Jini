import { arg, defineTool, requireInputRecord, requireString, ToolInputError,
  type ToolExecutionContext, type ToolRegistration } from '@jini-ai/core';
import type { ToolResultContentBlock } from '@jini-ai/core/contracts/tool-result-block';
import { fileTypeFromBuffer } from 'file-type';
import { imageSize } from 'image-size';
import type { getDocumentProxy } from 'unpdf';
import { loadEngine } from '../base/optional-engine.js';
import { FileProcessingError, type FileReadLimits } from '../base/contracts.js';
import { requireWithin, resolveLimits } from '../base/limits.js';
import { createPdfCanvasFactory, loadUnpdf } from './unpdf-engine.js';

export interface PdfRasterOptions {
  readonly page: number;
  readonly longEdge?: number;
  readonly format?: 'png' | 'jpeg';
}

function rasterViewport(
  page: Awaited<ReturnType<Awaited<ReturnType<typeof getDocumentProxy>>['getPage']>>,
  longEdge: number,
) {
  const natural = page.getViewport({ scale: 1 });
  const edge = Math.min(4000, Math.max(100, longEdge));
  const scale = Math.min(4, edge / Math.max(natural.width, natural.height));
  return page.getViewport({ scale });
}

async function rasterDocument(bytes: Uint8Array) {
  const { getResolvedPDFJS } = await loadUnpdf();
  const canvas = await loadEngine(() => import('@napi-rs/canvas'), '@napi-rs/canvas');
  const pdfjs = await getResolvedPDFJS();
  const CanvasFactory = await createPdfCanvasFactory({ canvas });
  return { createCanvas: canvas.createCanvas, task: pdfjs.getDocument({ data: Uint8Array.from(bytes), CanvasFactory,
    maxImageSize: 40_000_000, enableXfa: false, useWasm: false, useWorkerFetch: false, verbosity: 0 }) };
}

export async function openPdfRaster({ bytes, limits: overrides }: {
  bytes: Uint8Array; limits?: Partial<FileReadLimits>;
}) {
  const limits = resolveLimits({ maxOutputBytes: 24 * 1024 * 1024, ...overrides });
  requireWithin({ count: bytes.length, max: limits.maxInputBytes, message: 'The PDF exceeds the input byte limit.' });
  const { createCanvas, task } = await rasterDocument(bytes);
  try {
    const doc = await task.promise;
    if (await doc.getPermissions() !== null) {
      throw new FileProcessingError({ code: 'denied', message: 'Encrypted or permission-restricted PDFs cannot be rendered.' });
    }
    return {
      pageCount: doc.numPages,
      close: () => task.destroy(),
      raster: async ({ page, longEdge = 2400, format = 'jpeg' }: PdfRasterOptions) => {
        if (!Number.isSafeInteger(page) || page < 1 || page > doc.numPages || !Number.isFinite(longEdge)) {
          throw new FileProcessingError({ code: 'denied', message: 'Select an existing PDF page and a finite raster size.' });
        }
        const selected = await doc.getPage(page);
        const viewport = rasterViewport(selected, longEdge);
        const width = Math.max(1, Math.ceil(viewport.width));
        const height = Math.max(1, Math.ceil(viewport.height));
        const canvas = createCanvas(width, height);
        try {
          await selected.render({ canvas: canvas as unknown as Parameters<typeof selected.render>[0]['canvas'], viewport, background: '#ffffff' }).promise;
          const output = format === 'png' ? await canvas.encode('png') : await canvas.encode('jpeg', 92);
          requireWithin({ count: output.length, max: limits.maxOutputBytes, message: 'The rendered page exceeds the output byte limit.' });
          return { bytes: new Uint8Array(output), width, height };
        } finally {
          canvas.width = canvas.height = 1;
          selected.cleanup();
        }
      },
    };
  } catch (cause) {
    await task.destroy();
    if (cause instanceof FileProcessingError) throw cause;
    throw new FileProcessingError({ code: 'denied', cause, message: 'The PDF could not be opened for rendering.' });
  }
}

const imageMimes: ReadonlySet<string> = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const maxInputBytes = 16 * 1024 * 1024;
const maxResultBytes = 1024 * 1024;
// Inline images expand by a third in base64. Reserve room for the content envelope.
const maxImageBytes = Math.floor((maxResultBytes - 128) / 4) * 3;
const maxImagePixels = 16_000_000;

type FileViewScope = Pick<ToolExecutionContext, 'run' | 'principal'>;
type FileViewDependencies = {
  policy: ToolRegistration['policy'];
  /** Resolve opaque IDs inside the current app workspace, applying its read permissions and byte cap. */
  readAuthorizedFile(request: FileViewScope & { fileId: string; maxBytes: number }, options: { signal: AbortSignal }):
    Promise<Uint8Array | undefined>;
};

export type FileViewToolResult = {
  readonly content: readonly [Extract<ToolResultContentBlock, { type: 'image' }>];
} | {
  readonly isError: true;
  readonly content: readonly [Extract<ToolResultContentBlock, { type: 'text' }>];
};

const fileViewDescriptor = defineTool({
  id: 'view_file',
  purpose: 'View one workspace image or one PDF page.',
  description: [
    'View one workspace image or one PDF page.',
    'Use when: A question depends on the layout or visual details of an available file.',
    "Don't use when: You only need searchable text or table data. Use the file reader for those.",
    'Arguments: Pass a workspace file ID and optionally a one-based PDF page number.',
    'Returns: One inline image. PDF viewing defaults to the first page.',
    'Side effects: Reads the authorized file without changing it.',
    'Fails when: The file is unavailable, unsupported, unreadable, too large, or the page does not exist.',
  ].join('\n'),
  readOnly: true,
  sideEffects: 'none',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['fileId'],
    properties: {
      fileId: arg.string({ description: 'Opaque ID of a workspace file.' }, { minLength: 1, maxLength: 512 }),
      page: arg.number({ description: 'One-based PDF page number.' }, { integer: true, minimum: 1 }),
    },
  },
});

function fileViewRequest(input: unknown): { fileId: string; page: number | undefined } {
  const args = requireInputRecord({ input });
  const { page } = args;
  // Scope and limits come from the host. A caller only selects an ID and a page.
  if (Object.keys(args).some(key => key !== 'fileId' && key !== 'page')) {
    throw new ToolInputError({ message: 'Pass only a workspace file ID and an optional PDF page.' });
  }
  if (page !== undefined && !(typeof page === 'number' && Number.isSafeInteger(page) && page >= 1)) {
    throw new ToolInputError({ message: 'Use a positive PDF page number.' });
  }
  const fileId = requireString({ input: args, key: 'fileId' });
  if (fileId.length > 512) throw new ToolInputError({ message: 'Use a valid workspace file ID.' });
  return { fileId, page };
}

async function viewPdfPage(bytes: Uint8Array, page: number): Promise<FileViewToolResult> {
  const opened = await openPdfRaster({ bytes, limits: { maxInputBytes, maxOutputBytes: maxImageBytes } });
  try {
    const image = await opened.raster({ page, longEdge: 1600 });
    return imageResult(image.bytes, 'image/jpeg');
  } finally {
    await opened.close();
  }
}

function imageResult(bytes: Uint8Array, mimeType: string): FileViewToolResult {
  return { content: [{ type: 'image', mimeType, data: Buffer.from(bytes).toString('base64') }] };
}

function fileViewError(text: string): FileViewToolResult {
  return { isError: true, content: [{ type: 'text', text }] };
}

async function viewBytes(bytes: Uint8Array, page: number | undefined): Promise<FileViewToolResult> {
  requireWithin({ count: bytes.byteLength, max: maxInputBytes, message: 'The file exceeds the viewing limit.' });
  const type = await fileTypeFromBuffer(bytes);
  if (type?.mime === 'application/pdf') return viewPdfPage(bytes, page ?? 1);
  // File names and claimed MIME types cannot turn active content into an inline raster.
  if (!type || !imageMimes.has(type.mime) || page !== undefined) {
    return fileViewError('Choose a PNG, JPEG, GIF, WebP or a page from a PDF.');
  }
  requireWithin({ count: bytes.byteLength, max: maxImageBytes, message: 'The image exceeds the viewing limit.' });
  const { width, height } = imageSize(bytes);
  requireWithin({ count: width * height, max: maxImagePixels, message: 'The image has too many pixels.' });
  return imageResult(bytes, type.mime);
}

async function viewAuthorizedFile(deps: FileViewDependencies, { input, run, principal, signal }: ToolExecutionContext): Promise<FileViewToolResult> {
  const { fileId, page } = fileViewRequest(input);
  signal.throwIfAborted();
  try {
    const bytes = await deps.readAuthorizedFile({ fileId, run, principal, maxBytes: maxInputBytes }, { signal });
    signal.throwIfAborted();
    // Missing and inaccessible files have the same response.
    if (!bytes) return fileViewError('This file is unavailable.');
    const result = await viewBytes(bytes, page);
    signal.throwIfAborted();
    return result;
  } catch (error) {
    signal.throwIfAborted();
    // A storage or parser error may contain private paths or document content.
    if (error instanceof FileProcessingError && error.code === 'too_large') {
      return fileViewError('The file or rendered image exceeds the viewing limit.');
    }
    return fileViewError('This file could not be viewed. Check the file format and page number.');
  }
}

/** Register with the app's read policy and its authorized workspace file resolver. */
export function buildFileViewTool(deps: FileViewDependencies): Omit<ToolRegistration, 'handler'> & {
  handler(ctx: ToolExecutionContext): Promise<FileViewToolResult>;
} {
  return { descriptor: fileViewDescriptor, policy: deps.policy, handler: ctx => viewAuthorizedFile(deps, ctx) };
}

import type { ScreenAssets } from '../../offline-assets.js';
import { isAbortError } from '@jini-ai/core/text';
import { CanvasInputError, diagnosticLabel, rejectInput } from '../../commands/input.js';
import type { CanvasLintRequest, CanvasSignal } from '../../ports.js';
import { captureDeadline, type CaptureDeadline } from './deadline.js';
import { createCaptureFrame, loadCaptureFrame, type CaptureViewport } from './frame.js';

export interface BrowserOfflineDocumentKey {
  readonly boardId: string;
  readonly principalId: string;
  readonly revision: number;
  readonly screenId: string;
}

export interface BrowserOfflineSource extends BrowserOfflineDocumentKey {
  /** Authorized, script-free HTML with the pinned screen CSS and board tokens composed in. */
  readonly html: string;
  readonly assets?: ScreenAssets;
  readonly viewport: CaptureViewport;
  readonly assertCurrent: (options: { readonly signal: AbortSignal }) => boolean | Promise<boolean>;
}

export interface BrowserMeasureEnvironment {
  readonly document: Document;
  readonly resolveDocument: (
    required: CanvasLintRequest,
    options: { readonly signal: AbortSignal },
  ) => Promise<BrowserOfflineSource>;
}

class OfflineDocumentError extends Error {
  readonly code = 'canvas.port.failed';

  constructor(operation: 'measure' | 'lint', cause: unknown) {
    super(`${operation} could not complete offline rendering. Details: canvas.port.failed`, { cause });
  }
}

const maxTimeoutMs = 15_000;

export function offlineTimeout(timeoutMs = maxTimeoutMs): number {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
    rejectInput('canvas.input.field', 'timeoutMs must be a positive whole number.');
  }
  return Math.min(timeoutMs, maxTimeoutMs);
}

function staleDocument({ screenId, revision }: BrowserOfflineDocumentKey): never {
  return rejectInput('canvas.document.stale', `Screen ${diagnosticLabel(screenId)} no longer matches revision ${revision}.`);
}

function validateSource(source: BrowserOfflineSource, key: BrowserOfflineDocumentKey): void {
  // A matching screen ID or revision alone cannot identify the authorized source.
  if (source.boardId !== key.boardId || source.principalId !== key.principalId
      || source.revision !== key.revision || source.screenId !== key.screenId) staleDocument(key);
  if (typeof source.html !== 'string' || source.html.length > 4_000_000) {
    rejectInput('canvas.input.field', 'Offline document HTML must be text of at most 4000000 characters.');
  }
  const validSide = (side: number): boolean => Number.isInteger(side) && side >= 1 && side <= 4096;
  if (!validSide(source.viewport.width) || !validSide(source.viewport.height)) {
    rejectInput('canvas.input.field', 'Offline viewport sides must be whole CSS pixels between 1 and 4096.');
  }
}

async function assertCurrent(source: BrowserOfflineSource, key: BrowserOfflineDocumentKey, deadline: CaptureDeadline): Promise<void> {
  deadline.check();
  const current = await deadline.wait(Promise.resolve(source.assertCurrent({ signal: deadline.signal })));
  deadline.check();
  if (current !== true) staleDocument(key);
}

async function inspectFrame<T>(document: Document, source: BrowserOfflineSource, key: BrowserOfflineDocumentKey,
  deadline: CaptureDeadline, read: (doc: Document, deadline: CaptureDeadline) => T | Promise<T>): Promise<T> {
  const frame = createCaptureFrame({ document, assets: source.assets, viewport: source.viewport, html: source.html });
  try {
    const doc = await loadCaptureFrame({ body: document.body, frame, deadline, screenId: key.screenId });
    // Force initial layout so the font set reflects fonts used by the screen before awaiting it.
    doc.documentElement.getBoundingClientRect();
    await deadline.wait(doc.fonts.ready);
    await assertCurrent(source, key, deadline);
    const result = await deadline.wait(Promise.resolve(read(doc, deadline)));
    await assertCurrent(source, key, deadline);
    return result;
  } finally {
    frame.remove();
  }
}

export async function withOfflineDocument<T>({ document, resolveDocument }: BrowserMeasureEnvironment,
  request: CanvasLintRequest, signal: CanvasSignal, timeoutMs: number,
  read: (doc: Document, deadline: CaptureDeadline) => T | Promise<T>, operation: 'measure' | 'lint' = 'measure'): Promise<T> {
  const { board, principal, screenId } = request;
  const key = { boardId: board.id, principalId: principal.id, screenId, revision: board.revision };
  const deadline = captureDeadline(timeoutMs, { signal });
  try {
    deadline.check();
    const source = await deadline.wait(resolveDocument(request, { signal: deadline.signal }));
    deadline.check();
    validateSource(source, key);
    await assertCurrent(source, key, deadline);
    return await inspectFrame(document, source, key, deadline, read);
  } catch (cause) {
    // The deadline signal also includes the caller's cancellation, which must retain its reason.
    signal.throwIfAborted();
    if (deadline.signal.aborted) rejectInput('canvas.document.timeout', `Offline rendering exceeded ${timeoutMs} ms.`);
    if (cause instanceof CanvasInputError || isAbortError({ error: cause })) throw cause;
    throw new OfflineDocumentError(operation, cause);
  } finally {
    deadline.dispose();
  }
}

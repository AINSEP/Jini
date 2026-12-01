/** Shared viewport, typed errors and deadlines for native URL capture. */
export interface RenderViewport {
  width: number;
  height: number;
  deviceScaleFactor?: number;
}

/**
 * Controls what an offscreen render is allowed to do while rendering
 * caller-supplied HTML. Defaults (enforced by adapters, not this file)
 * are the safe ones: no navigation away from the given document, no
 * network access beyond `allowedOrigins`.
 */
export interface RenderResourcePolicy {
  javascript?: boolean;
  allowNavigation?: boolean;
  allowedOrigins?: string[];
  /** Explicit opt-out from the default remote-network block, used only when no allowlist is supplied. */
  allowUnrestrictedNetwork?: boolean;
}

export interface RenderOptions {
  viewport?: RenderViewport;
  timeoutMs?: number;
  signal?: AbortSignal;
  resourcePolicy?: RenderResourcePolicy;
}

export interface PdfMargins {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
}

export interface RenderToPdfOptions extends RenderOptions {
  landscape?: boolean;
  printBackground?: boolean;
  pageWidth?: number;
  pageHeight?: number;
  margins?: PdfMargins;
}

export interface CaptureOptions extends RenderOptions {
  clip?: { x: number; y: number; width: number; height: number };
}

export interface ExportArtifactOptions extends RenderOptions {
  format: string;
  extra?: Record<string, unknown>;
}

export type RenderServiceErrorCode = 'timeout' | 'aborted' | 'load-failed' | 'navigation-blocked' | 'not-implemented';

export class RenderServiceError extends Error {
  readonly code: RenderServiceErrorCode;

  constructor({ message, code }: { message: string; code: RenderServiceErrorCode }) {
    super(message);
    this.name = 'RenderServiceError';
    this.code = code;
  }
}

export interface RenderService {
  renderToPdf({ html }: { html: string }, options?: RenderToPdfOptions): Promise<Uint8Array>;
  capture({ html }: { html: string }, options?: CaptureOptions): Promise<Uint8Array>;
  exportArtifact(requiredArgs: { html: string; format: string }, options?: Omit<ExportArtifactOptions, 'format'>): Promise<unknown>;
}

/** Data-URL-encodes HTML for loading into an offscreen renderer, base64 (not `encodeURIComponent`) to avoid per-platform URL-length/charset surprises with large documents. */
export function htmlToDataUrl({ html }: { html: string }): string {
  return `data:text/html;base64,${Buffer.from(html, 'utf8').toString('base64')}`;
}

export function isOriginAllowed({ url }: { url: string }, { allowedOrigins, allowUnrestrictedNetwork }: { allowedOrigins?: string[] | undefined; allowUnrestrictedNetwork?: boolean | undefined } = {}): boolean {
  if (url.startsWith('data:') || url.startsWith('about:')) return true;
  if (allowedOrigins == null && allowUnrestrictedNetwork === true) return true;
  try {
    return (allowedOrigins ?? []).includes(new URL(url).origin);
  } catch {
    return false;
  }
}

/**
 * Races a promise against a timeout and an optional `AbortSignal`,
 * normalizing both into `RenderServiceError`. Shared by every adapter so
 * the timeout/abort contract behaves identically regardless of backend.
 */
export async function withRenderTimeout<T>({ promise }: { promise: Promise<T> }, { timeoutMs, signal }: { timeoutMs?: number | undefined; signal?: AbortSignal | undefined } = {}): Promise<T> {
  if (signal?.aborted) throw new RenderServiceError({ message: 'render aborted before starting', code: 'aborted' });
  if (timeoutMs == null && signal == null) return promise;

  return await new Promise<T>((resolve, reject) => {
    let settled = false;
    // Every other settlement clears the timer, so its callback only runs while unsettled.
    const timer =
      timeoutMs == null
        ? null
          : setTimeout(() => {
            settled = true;
            signal?.removeEventListener('abort', onAbort);
            reject(new RenderServiceError({ message: `render timed out after ${timeoutMs}ms`, code: 'timeout' }));
          }, timeoutMs);

    // Other settlements detach this once-only listener before it can run.
    const onAbort = () => {
      settled = true;
      if (timer != null) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(new RenderServiceError({ message: 'render aborted', code: 'aborted' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    const cleanup = () => {
      settled = true;
      if (timer != null) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    promise.then(
      (value) => {
        if (settled) return;
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        cleanup();
        reject(error);
      },
    );
  });
}

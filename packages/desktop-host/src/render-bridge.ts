/** Private native-render transport. Deliver its configuration over private startup IPC, never
 * a child OS environment, renderer/preload bridge or boot-token log.
 */
import { observed, orFallback, orFallbackSync } from '@jini-ai/core/errors/idioms';
import { recordFailureReference, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { RenderServiceError, type RenderServiceErrorCode } from './render-service.js';
import {
  readUrlCaptureRequest,
  URL_CAPTURE_MAX_BYTES,
  URL_CAPTURE_TIMEOUT_MS,
  type UrlCapturePort,
  type UrlCaptureRequest,
  type UrlCaptureResult,
} from './url-capture.js';

/** The error code for every capture that could not be loaded or delivered intact. */
const LOAD_FAILED = 'load-failed' satisfies RenderServiceErrorCode;

export const RENDER_BRIDGE_URL_ENV = 'JINI_DESKTOP_RENDER_URL';
export const RENDER_BRIDGE_TOKEN_ENV = 'JINI_DESKTOP_RENDER_TOKEN';
const PDF_CAPABILITY = 'JINI_DESKTOP_RENDER_PDF';
const PDF_TIMEOUT_MS = 60_000;
const PDF_MAX_BYTES = 16 * 1024 * 1024;
const PDF_PATH = '/capture/pdf';

export type DesktopPdfCapture = (
  required: { html: string },
  optional?: { signal?: AbortSignal | undefined },
) => Promise<Uint8Array>;

const MAX_WIRE_BYTES = Math.ceil(URL_CAPTURE_MAX_BYTES / 3) * 4 + 8192;

/** Bounded body reader shared by server requests and client responses; never buffers past cap.
 * @throws RenderServiceError when the peer exceeds the byte limit. @complexity O(bytes).
 */
async function readBody({ stream, limit }: { stream: AsyncIterable<Uint8Array>; limit: number }): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.byteLength;
    if (size > limit) throw new RenderServiceError({ code: LOAD_FAILED, message: 'capture transport size limit exceeded' });
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/** Constant-time capability comparison, including a length check before the native primitive. */
function authorized({ authorization, token }: { authorization: string | undefined; token: string }): boolean {
  const actual = Buffer.from(authorization ?? '');
  const expected = Buffer.from(`Bearer ${token}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** The per-request deadline clock; defaults to the global `setTimeout`/`clearTimeout`. */
export interface RenderBridgeTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

type RenderBridgeOptions = {
  createServer?: typeof createServer;
  timers?: RenderBridgeTimers;
  reporter?: Pick<ErrorReporter, 'record'> | undefined;
};

type CaptureReply = { status: number; body?: string | Uint8Array; contentType?: string };
const CAPTURE_RECOVERY = 'The desktop could not capture the page. Try the capture again.';

function failedCapture({ error, cancelled }: { error: unknown; cancelled: boolean }, { reporter }: RenderBridgeOptions): CaptureReply {
  if (cancelled || error instanceof RenderServiceError) {
    const code = error instanceof RenderServiceError ? error.code : LOAD_FAILED;
    return { status: 400, body: JSON.stringify({ error: code }) };
  }
  const errorId = recordFailureReference({ error, step: 'Capture desktop page', operation: 'desktop.capture' }, { reporter });
  return { status: 500, body: JSON.stringify({ error: LOAD_FAILED, errorId, message: CAPTURE_RECOVERY }) };
}

function writeCaptureReply(
  { res, reply }: { res: ServerResponse; reply: CaptureReply },
  { reporter }: RenderBridgeOptions,
): void {
  if (res.destroyed) return;
  function writeFailed(error: unknown): void {
    const errorId = recordFailureReference({ error, step: 'Write desktop capture reply', operation: 'desktop.capture.reply' }, { reporter });
    if (res.headersSent || res.destroyed) {
      res.destroy();
      return;
    }
    // There may still be room for an error frame if the original response never started.
    orFallbackSync({
      work: () => res.writeHead(500, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ error: LOAD_FAILED, errorId, message: CAPTURE_RECOVERY })),
      fallback: undefined, step: 'Write desktop capture reference',
    }, { observe: () => { res.destroy(); } });
  }
  // A synchronous write failure and the later stream error belong to the same reply.
  let failed = false;
  const failOnce = (error: unknown): void => {
    if (failed) { res.destroy(); return; }
    failed = true;
    writeFailed(error);
  };
  const finish = (): void => { res.removeListener('error', failOnce); };
  res.on('error', failOnce);
  res.once('finish', finish);
  res.once('close', finish);
  orFallbackSync({ work: () => {
    if (reply.body === undefined) res.writeHead(reply.status).end();
    else res.writeHead(reply.status, { 'Content-Type': reply.contentType ?? 'application/json' }).end(reply.body);
  }, fallback: undefined, step: 'Write desktop capture reply' }, { observe: ({ error }) => failOnce(error) });
}

function readCaptureInput({ body }: { body: Buffer }): UrlCaptureRequest {
  const value: unknown = orFallbackSync({
    work: () => JSON.parse(body.toString('utf8')) as unknown, fallback: undefined, step: 'Read desktop capture JSON',
  });
  return readUrlCaptureRequest({ value });
}

function readPdfInput(value: unknown): { html: string } {
  const html = (value as { html?: unknown } | null)?.html;
  // Rebuild the request so the caller cannot set native window or resource policy options.
  if (typeof html !== 'string' || html.length === 0 || Buffer.byteLength(html) > PDF_MAX_BYTES) {
    throw new RenderServiceError({ code: LOAD_FAILED, message: 'invalid PDF capture input' });
  }
  return { html };
}

async function capturePdf({ req, renderPdf, signal }: {
  req: IncomingMessage; renderPdf: DesktopPdfCapture; signal: AbortSignal;
}): Promise<CaptureReply> {
  const body = await readBody({ stream: req, limit: PDF_MAX_BYTES });
  const value: unknown = orFallbackSync({
    work: () => JSON.parse(body.toString('utf8')) as unknown, fallback: undefined, step: 'Read desktop PDF capture JSON',
  });
  const pdf = await renderPdf(readPdfInput(value), { signal });
  // Bound what crosses the process boundary and reject failed native prints with no output.
  if (pdf.byteLength === 0 || pdf.byteLength > PDF_MAX_BYTES) {
    throw new RenderServiceError({ code: LOAD_FAILED, message: 'invalid PDF capture output size' });
  }
  return { status: 200, body: pdf, contentType: 'application/pdf' };
}

async function captureUrl({ req, capture, signal }: {
  req: IncomingMessage; capture: UrlCapturePort; signal: AbortSignal;
}): Promise<CaptureReply> {
  const request = readCaptureInput({ body: await readBody({ stream: req, limit: 8192 }) });
  const result = await capture.captureUrl(request, { signal });
  if (result.png.byteLength > URL_CAPTURE_MAX_BYTES) throw new RenderServiceError({ code: LOAD_FAILED, message: 'capture too large' });
  return { status: 200, body: JSON.stringify({ ...result, png: Buffer.from(result.png).toString('base64') }) };
}

async function captureWithDeadline(
  { work, req, res, controller, timers, timeoutMs }: {
    work: (signal: AbortSignal) => Promise<CaptureReply>; req: IncomingMessage; res: ServerResponse;
    controller: AbortController; timers: RenderBridgeTimers; timeoutMs: number;
  },
  options: RenderBridgeOptions,
): Promise<CaptureReply> {
  const abort = (): void => controller.abort();
  const timer = timers.setTimeout(() => {
    controller.abort();
    // A peer that authenticated and then stopped sending its JSON must release the slot too.
    req.destroy();
  }, timeoutMs);
  res.once('close', abort);
  try {
    return await work(controller.signal);
  } catch (error) {
    return failedCapture({ error, cancelled: controller.signal.aborted || req.aborted || res.destroyed }, options);
  } finally {
    timers.clearTimeout(timer);
    res.removeListener('close', abort);
  }
}

function captureOperation({ req, capture, renderPdf }: {
  req: IncomingMessage; capture: UrlCapturePort; renderPdf: DesktopPdfCapture | undefined;
}): { work(signal: AbortSignal): Promise<CaptureReply>; timeoutMs: number } {
  // Only an admitted PDF route can reach the native printer.
  if (req.url === PDF_PATH && renderPdf) {
    return { work: signal => capturePdf({ req, renderPdf, signal }), timeoutMs: PDF_TIMEOUT_MS };
  }
  return { work: signal => captureUrl({ req, capture, signal }), timeoutMs: URL_CAPTURE_TIMEOUT_MS };
}

function isAdmittedCapture({ req, token, pdfAvailable }: {
  req: IncomingMessage; token: string; pdfAvailable: boolean;
}): boolean {
  const knownRoute = (req.method === 'POST' && (req.url === '/capture' || (pdfAvailable && req.url === PDF_PATH)))
    || (req.method === 'GET' && req.url === '/capture/origins');
  return knownRoute && !req.headers.origin
    && authorized({ authorization: req.headers.authorization, token });
}

/** Start one per launched server. No public bind, browser credentials, redirects or cookies.
 * @example const bridge = await startRenderBridge({ capture }); // deliver bridge.env over startup IPC
 * @complexity O(bytes) per capture; one active render, at most 16 MiB of PNG output.
 */
export async function startRenderBridge(
  { capture, allowedLocalOrigins, renderPdf }: {
    capture: UrlCapturePort; allowedLocalOrigins?: () => readonly string[]; renderPdf?: DesktopPdfCapture;
  },
  { createServer: makeServer = createServer, timers = { setTimeout, clearTimeout }, reporter }: RenderBridgeOptions = {},
): Promise<{ env: Record<string, string>; close(): void }> {
  const token = randomBytes(32).toString('hex');
  const options = { reporter };
  let active: AbortController | undefined;
  let closed = false;
  /** Auth and bounds precede rendering; disconnect cancels work and never leaks a native error. */
  async function handle({ req, res }: { req: IncomingMessage; res: ServerResponse }): Promise<void> {
    res.setHeader('Cache-Control', 'no-store');
    if (!isAdmittedCapture({ req, token, pdfAvailable: renderPdf !== undefined })) { writeCaptureReply({ res, reply: { status: 403 } }, options); return; }
    if (!closed && req.method === 'GET') {
      writeCaptureReply({ res, reply: { status: 200, body: JSON.stringify(allowedLocalOrigins?.() ?? []) } }, options);
      return;
    }
    if (closed || active) { writeCaptureReply({ res, reply: { status: 429 } }, options); return; }
    const controller = new AbortController();
    active = controller;
    try {
      const operation = captureOperation({ req, capture, renderPdf });
      const reply = await captureWithDeadline({ ...operation, req, res, controller, timers }, options);
      writeCaptureReply({ res, reply }, options);
    } finally {
      active = undefined;
    }
  }
  const server = makeServer((req, res) => {
    observed({ promise: orFallback({ work: () => handle({ req, res }), fallback: undefined, step: 'Handle desktop capture request' }, {
      observe: ({ error, step }) => {
        if (res.headersSent) {
          recordFailureReference({ error, step, operation: 'desktop.capture.reply' }, options);
          res.destroy();
        } else {
          writeCaptureReply({ res, reply: failedCapture({ error, cancelled: res.destroyed }, options) }, options);
        }
      },
    }) });
  });
  server.requestTimeout = renderPdf ? PDF_TIMEOUT_MS : URL_CAPTURE_TIMEOUT_MS;
  server.headersTimeout = 5000;
  server.maxConnections = 4;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.removeListener('error', reject); resolve(); });
  });
  const address = server.address() as { port: number };
  return { env: { [RENDER_BRIDGE_URL_ENV]: `http://127.0.0.1:${address.port}/capture`, [RENDER_BRIDGE_TOKEN_ENV]: token, ...(renderPdf && { [PDF_CAPABILITY]: '1' }) },
    close() { closed = true; active?.abort(); server.close(); server.closeAllConnections(); } };
}

function isPrivateCaptureEndpoint({ url }: { url: URL }, _options = {}): boolean {
  const loopbackCapture = url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname === '/capture';
  if (!loopbackCapture) return false;
  return !url.username && !url.password && !url.search && !url.hash;
}

function captureResponseError({ code, errorId }: { code: unknown; errorId: unknown }): RenderServiceError {
  const known: RenderServiceErrorCode[] = ['timeout', 'aborted', LOAD_FAILED, 'navigation-blocked', 'not-implemented'];
  const safeCode = known.find(candidate => candidate === code) ?? LOAD_FAILED;
  const hasReference = typeof errorId === 'string' && /^ERR-(?:[0-9A-F]{4}-){3}[0-9A-F]{4}$/u.test(errorId);
  const message = hasReference ? `${CAPTURE_RECOVERY} (error ${errorId})` : 'desktop capture failed';
  return new RenderServiceError({ code: safeCode, message });
}

async function readCaptureJson({ response, limit }: { response: Response; limit: number }) {
  if (!response.body) throw new RenderServiceError({ code: LOAD_FAILED, message: 'empty desktop capture response' });
  const data = JSON.parse((await readBody({ stream: response.body as unknown as AsyncIterable<Uint8Array>, limit })).toString('utf8'));
  if (!response.ok) throw captureResponseError({ code: data.error, errorId: data.errorId });
  return data;
}

async function readCaptureResponse({ response }: { response: Response }, _options = {}): Promise<UrlCaptureResult> {
  const data = await readCaptureJson({ response, limit: MAX_WIRE_BYTES });
  if (typeof data.png !== 'string' || data.png.length > MAX_WIRE_BYTES) throw new RenderServiceError({ code: LOAD_FAILED, message: 'invalid desktop capture response' });
  const png = Buffer.from(data.png, 'base64');
  if (png.byteLength > URL_CAPTURE_MAX_BYTES) throw new RenderServiceError({ code: LOAD_FAILED, message: 'capture too large' });
  return { ...data, png };
}

function readBridgeSettings({ env }: { env: Record<string, string | undefined> }): { url: URL; token: string } | null {
  const endpoint = env[RENDER_BRIDGE_URL_ENV];
  const token = env[RENDER_BRIDGE_TOKEN_ENV];
  if (endpoint === undefined && token === undefined) return null;
  let url: URL;
  try { url = new URL(endpoint ?? ''); } catch { throw new RenderServiceError({ code: LOAD_FAILED, message: 'invalid desktop capture channel' }); }
  if (!isPrivateCaptureEndpoint({ url }) || token === undefined || !/^[a-f0-9]{64}$/.test(token)) {
    throw new RenderServiceError({ code: LOAD_FAILED, message: 'invalid desktop capture channel' });
  }
  return { url, token };
}

/** Detect a complete private bridge contract; a partial/invalid contract fails closed.
 * No bridge returns null so hosts retain their current browser fallback.
 * @example const capture = renderBridgeFromEnv({ env: privateStartupConfiguration });
 * @complexity O(1), plus bounded request/PNG bytes per capture.
 */
export function renderBridgeFromEnv(
  { env }: { env: Record<string, string | undefined> }, { fetch: send = globalThis.fetch }: { fetch?: typeof globalThis.fetch } = {},
): (UrlCapturePort & { allowedLocalOrigins(): Promise<readonly string[]>; renderPdf?: DesktopPdfCapture }) | null {
  const settings = readBridgeSettings({ env });
  if (!settings) return null;
  const { url, token } = settings;
  async function allowedLocalOrigins(): Promise<readonly string[]> {
    try {
      const response = await send(`${url.href}/origins`, { method: 'GET', redirect: 'error',
        headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
      if (response.ok && response.body) {
        const body = await readBody({ stream: response.body as unknown as AsyncIterable<Uint8Array>, limit: 8192 });
        const origins: unknown = JSON.parse(body.toString('utf8'));
        if (Array.isArray(origins) && origins.every(origin => typeof origin === 'string')) return origins;
      }
    } catch {
      throw new RenderServiceError({ code: LOAD_FAILED, message: 'The desktop site list is unavailable. Reopen the desktop app and retry.' });
    }
    throw new RenderServiceError({ code: LOAD_FAILED, message: 'The desktop returned an invalid site list. Update the desktop app and retry.' });
  }
  const channel = { send, url, token };
  return {
    allowedLocalOrigins,
    async captureUrl(request, { signal } = {}): Promise<UrlCaptureResult> {
      return postCapture({ channel, payload: readUrlCaptureRequest({ value: request }), read: readCaptureResponse },
        { signal, timeoutMs: URL_CAPTURE_TIMEOUT_MS });
    },
    // Only advertise the native printer when the desktop startup explicitly supplied it.
    ...(env[PDF_CAPABILITY] === '1' && { renderPdf: (request: { html: string }, { signal }: { signal?: AbortSignal | undefined } = {}) =>
      postCapture({ channel: { ...channel, url: new URL(PDF_PATH, url) }, payload: readPdfInput(request), read: readPdfResponse },
        { signal, timeoutMs: PDF_TIMEOUT_MS }) }),
  };
}

async function readPdfResponse({ response }: { response: Response }): Promise<Uint8Array> {
  // Refusal frames use the same safe JSON as URL capture.
  if (!response.ok) await readCaptureJson({ response, limit: 8192 });
  if (!response.body || response.headers.get('content-type') !== 'application/pdf') {
    throw new RenderServiceError({ code: LOAD_FAILED, message: 'invalid desktop PDF response' });
  }
  const body = await readBody({ stream: response.body as unknown as AsyncIterable<Uint8Array>, limit: PDF_MAX_BYTES });
  if (body.byteLength === 0) throw new RenderServiceError({ code: LOAD_FAILED, message: 'empty desktop PDF response' });
  return body;
}

async function postCapture<Result>(
  { channel, payload, read }: { channel: { send: typeof fetch; url: URL; token: string }; payload: unknown;
    read(required: { response: Response }): Promise<Result> },
  { signal, timeoutMs }: { signal?: AbortSignal | undefined; timeoutMs: number },
): Promise<Result> {
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    const response = await channel.send(channel.url.href, { method: 'POST', redirect: 'error',
      headers: { Authorization: `Bearer ${channel.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload), signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    return await read({ response });
  } catch (error) {
    if (error instanceof RenderServiceError) throw error;
    const cancelledCode = signal?.aborted ? 'aborted' : LOAD_FAILED;
    const code = timeout.aborted ? 'timeout' : cancelledCode;
    throw new RenderServiceError({ code, message: 'desktop capture channel unavailable' });
  }
}

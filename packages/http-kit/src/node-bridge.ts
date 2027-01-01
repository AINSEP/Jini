/**
 * @file Serves a `Server` route table from Node's `http` request/response objects. This is the
 * only code a host adapter needs: plain `node:http` calls `handle` with no `next`; an Express (4 or
 * 5) host mounts `handle` as one middleware and passes `next`, so unmatched requests and handler
 * errors fall through to the host's own routes and error handler. Express's `req`/`res` ARE Node's
 * `IncomingMessage`/`ServerResponse`, which is why moving the host to Express 5 changes nothing here.
 */
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { describeErrorForLog, type SecretRedactionPattern } from '@jini-ai/core';
import { createConsoleLogger, type Logger } from '@jini-ai/core/primitives';
import { orFallback, orFallbackSync } from '@jini-ai/core/errors/idioms';
import { mintToolErrorId } from '@jini-ai/core/errors/error-id';
import { createRouteTable, type RouteMatch, type Server, type ServerHandler, type ServerRoute } from '@jini-ai/core/contracts/server';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import { recordHttpFailure } from './reporter-internal-error.js';
import { parsedRequestBody } from './request.js';
import { assertByteLimit, readBoundedBody } from './node-body.js';
import { bodyRefusal } from './node-body-refusal.js';
import { validateRequestMetadata, type RequestMetadataPolicy, type RequestMetadataResult } from './node-metadata.js';
import { sendWebResponse } from './node-response.js';
import { bindNodeResponseLifetime } from './node-response-lifetime.js';

export { sendWebResponse, type SendWebResponseOptions } from './node-response.js';
export { sendHtmlResponse } from './node-html-response.js';
export { sendFileResponse } from './node-file-response.js';
export { readBoundedBody, readBoundedBytes, type BodySource, type ByteBodyResult, type BoundedBytesOptions, type BoundedBodyOptions, type BoundedBodyResult, type BoundedBodyFailure } from './node-body.js';
export { sendBoundedBodyRefusal } from './node-body-refusal.js';
export { validateRequestMetadata, type RequestMetadataPolicy, type RequestMetadataResult } from './node-metadata.js';

/** Optional per-request hints from a host framework that already touched the request. */
export interface NodeDispatchOptions {
  /** Hand unmatched requests (`next()`) and handler failures (`next(error)`) to the host. */
  readonly next?: (error?: unknown) => void;
  /** Receives only the registered template, before the route begins serving. */
  readonly onRouteMatch?: (required: { pattern: string }) => void;
  /** `scheme://host` for `Request.url`; a host behind a trusted proxy passes its own view. Defaults to `http://<Host header>`. */
  readonly origin?: string;
  /** The listener's disconnect signal, if it owns the request lifecycle. */
  readonly signal?: AbortSignal;
  /**
   * The body an upstream parser already produced (Express: `req.body`). Used only when that
   * parser has consumed the stream: a `Buffer`/`Uint8Array` is passed on byte for byte, a string
   * as text, anything else as JSON. Without this, a converted route behind a blanket
   * `express.json()` would see an empty body.
   */
  readonly parsedBody?: unknown;
  /**
   * Trusted per-request values the host's own code established before this request reached the
   * dispatcher (Express: `res.locals`, where host authentication put the signed-in principal).
   * Handlers and middleware get a fresh `locals` seeded with these. Only values the host itself
   * set belong here, never anything rebuilt from request headers or body: the routes behind the
   * dispatcher trust them as the host's verdict.
   */
  readonly locals?: Readonly<Record<string, unknown>>;
}

/** One unhandled failure, with the reference its 500 answer showed the caller. */
export interface UnhandledErrorReport {
  readonly error: unknown;
  /** Also in the plain-words 500 body (when one could still be sent), so a pasted reference finds this log line. */
  readonly reference: string;
}

/** Optional settings for {@link createNodeDispatcher}. */
export interface NodeDispatcherOptions {
  /**
   * Where a handler failure goes when no `next` was given, and where a failure after the headers
   * were sent always goes (default: redacted, to stderr). A sink that throws is contained: the
   * dispatcher writes one fixed line to stderr instead and carries on.
   */
  readonly onUnhandledError?: (required: UnhandledErrorReport) => void;
  /**
   * Extra credential shapes the default stderr sink masks on top of the shared redactor's own
   * in older dispatcher versions. Jini stays vendor-neutral and knows no host's key formats, so
   * the host injects them (a host passes its own API key shape). Ignored when `onUnhandledError`
   * is given: that sink owns redaction.
   * @deprecated Configure the incident reporter's redaction policy at composition for these shapes.
   */
  readonly redactionPatterns?: readonly SecretRedactionPattern[];
  readonly logger?: Pick<Logger, 'error'>;
  /**
   * The host's error reporter. When given, it is the one reference source: an unhandled failure is
   * recorded once (one host record, one tracker report) and the plain-words 500 shows its ERR- ID, so
   * `onUnhandledError` and `redactionPatterns` are ignored (the reporter owns redaction). Only
   * `record` is used, with no tracker: a route behind the bridge that is already traced (a reporter-mode
   * JSON route) owns its own `http.route` operation, and the bridge never opens a second one around it.
   */
  readonly reporter?: Pick<ErrorReporter, 'record'>;
  /**
   * For a host that replaces Express routes with route lists and must keep answering what Express
   * answered. Paths match as Express 4 matches by default (fixed segments ignore letter case, one
   * trailing slash is accepted); a `:name` segment that is not valid percent-encoding is a 400
   * (handed to the host as an error with `status` 400 when `next` is given, so its own error page
   * answers, otherwise a plain-words 400); and an OPTIONS request for a path some route owns is
   * answered here, 200 with `Allow` and the methods as the body, as Express answered it. That last
   * answer is for a host with no CORS layer above the dispatcher: a CORS layer answers a preflight
   * itself and the request never gets here. Default `false`: exact paths, and OPTIONS goes to the host.
   */
  readonly expressCompatible?: boolean;
  /** Opt into strict raw request validation. Omit to preserve the host's existing admission. */
  readonly metadataPolicy?: RequestMetadataPolicy;
}

export interface NodeDispatchRoute extends ServerRoute {
  /** Verify the full body before invoking the route. Unbounded routes retain their streaming reader. */
  readonly maxBodyBytes?: number;
}

interface NodeDispatchServer extends Server {
  route(requiredArgs: NodeDispatchRoute, optionalArgs?: Record<string, never>): void;
}

export interface NodeDispatcher {
  /** Register routes here; they are served by `handle`. */
  readonly server: NodeDispatchServer;
  /** Serves one request. Never rejects: every failure is answered or handed to `next(error)`. */
  handle(requiredArgs: { readonly incoming: IncomingMessage; readonly out: ServerResponse }, optionalArgs?: NodeDispatchOptions): Promise<void>;
}

/**
 * How many times longer a JSON text can get when it is parsed and printed again
 * (`JSON.stringify(JSON.parse(text))`), which is what {@link parsedRequestBody} does to a body an upstream
 * parser already read. The only JSON production that grows is a number written in exponent form:
 * `1e20` (4 bytes) prints as `100000000000000000000` (21 bytes), 21 / 4 = 5.25. Nothing does worse:
 * from `1e21` up JavaScript prints the exponent form again, and a sign, a longer mantissa or a
 * negative exponent adds input bytes faster than output bytes. Strings, escapes, whitespace and
 * duplicate keys never grow.
 */
const JSON_RESERIALIZE_MAX_EXPANSION = 5.25;

/**
 * Largest size a body of `parserLimitBytes` can have after the bridge re-serializes it. See JSON_RESERIALIZE_MAX_EXPANSION.
 * A host with a JSON parser in front of the dispatcher passes this as the route-side body limit:
 * the parser has already applied the real limit to the bytes on the wire, and the route limit
 * only has to be large enough never to refuse a body the parser accepted.
 */
export function maxReserializedJsonBytes(required: { parserLimitBytes: number }, _optional: Record<string, never> = {}): number {
  return Math.ceil(required.parserLimitBytes * JSON_RESERIALIZE_MAX_EXPANSION);
}

/**
 * The request path exactly as received, plus the URL for the web `Request`; `null` when no URL
 * can be built (a Host header that is not a host, an absolute-form or `*` request target).
 * Routes match on the raw path, never on a parsed URL's pathname: the URL parser resolves `..`
 * and would read `//a/b` as host `a` + path `/b`, so it could pick a different route than the
 * one the host framework's own gates looked at. The URL takes only the origin's scheme and host,
 * so a Host header carrying a path cannot shift the path either.
 */
function requestTarget({ incoming, origin }: { incoming: IncomingMessage; origin: string | undefined }): { pathname: string; url: URL } | null {
  const target = incoming.url ?? '/';
  if (!target.startsWith('/')) return null;
  const pathname = /^[^?#]*/.exec(target)?.[0] ?? target;
  try {
    const url = new URL(new URL(origin ?? `http://${incoming.headers.host ?? 'localhost'}`).origin);
    url.pathname = pathname;
    url.search = target.slice(pathname.length).split('#')[0] ?? '';
    return { pathname, url };
  } catch {
    return null;
  }
}

/**
 * Makes the headers describe a body the bridge rebuilt from `parsedBody` instead of the one that
 * was on the wire: `content-length` is the rebuilt byte length, `content-encoding` and
 * `transfer-encoding` go. The upstream parser already decoded and de-chunked what it read (Express
 * inflates gzip by default), and core's `readBodyBytes` refuses any `content-encoding` other than
 * identity and compares `content-length` to its limit. Left as received, a gzip JSON call the
 * host's parser accepted would be answered 415 behind the bridge.
 */
function describeRebuiltBody({ headers, body }: { headers: Headers; body: Uint8Array | string }): void {
  headers.set('content-length', String(typeof body === 'string' ? Buffer.byteLength(body) : body.byteLength));
  headers.delete('content-encoding');
  headers.delete('transfer-encoding');
}

type WebBody = ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer> | string | null;
interface RequestParts {
  incoming: IncomingMessage;
  headers: Headers;
  parsedBody: unknown;
}

/** The body for the web `Request`: the untouched stream, or what an upstream parser left of it (with `headers` corrected to match). */
function requestBody({ incoming, headers, parsedBody }: RequestParts): WebBody {
  if (!incoming.readableEnded) return Readable.toWeb(incoming) as ReadableStream<Uint8Array>;
  // An upstream parser has drained the socket; rebuild from what it produced, not from the empty stream.
  const body = parsedRequestBody({ body: parsedBody });
  const rebuilt = body instanceof Uint8Array ? new Uint8Array(body) : body;
  if (rebuilt !== null) describeRebuiltBody({ headers, body: rebuilt });
  return rebuilt;
}

/**
 * The headers of a Node request as web `Headers`: the one view of a header every route handler is given.
 * A host that reads headers outside the bridge (its own route calling code that takes a web request)
 * builds them with this, so a header reads the same either way. Node has already joined a repeated
 * header (`cookie` with `; `, most others with `, `); one it keeps as a list (`set-cookie`) becomes one entry per value.
 * @param required.incoming - The request as Node read it; its headers are copied at the moment of the call.
 * @complexity O(headers) time and space; no I/O.
 */
export function nodeRequestHeaders({ incoming }: { readonly incoming: Pick<IncomingMessage, 'headers'> }, _optional: Record<string, never> = {}): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    // Node gives a repeated header as an array; each value becomes its own entry.
    for (const item of [value].flat()) if (item !== undefined) headers.append(name, item);
  }
  return headers;
}

function closeWithBodyRefusal(reason: 'too-large' | 'interrupted'): Response {
  const response = bodyRefusal(reason);
  response.headers.set('connection', 'close');
  return response;
}

async function boundedRequestBody(parts: RequestParts, maxBodyBytes: number): Promise<WebBody | Response> {
  if (parts.incoming.readableEnded) {
    const body = requestBody(parts);
    // A host parser may already have consumed and inflated the original body. Use the rebuilt byte length.
    return Number(parts.headers.get('content-length')) > maxBodyBytes ? closeWithBodyRefusal('too-large') : body;
  }
  const result = await readBoundedBody({ incoming: parts.incoming }, { maxBytes: maxBodyBytes });
  if (result.ok) return result.bytes;
  return closeWithBodyRefusal(result.reason === 'too-large' ? 'too-large' : 'interrupted');
}

async function toWebRequest({ incoming, url, signal, parsedBody }: {
  incoming: IncomingMessage; url: URL; signal: AbortSignal; parsedBody: unknown;
}, { maxBodyBytes }: { maxBodyBytes: number | undefined }): Promise<Request | Response> {
  const headers = nodeRequestHeaders({ incoming });
  const method = incoming.method ?? 'GET';
  const bodyless = method === 'GET' || method === 'HEAD';
  const parts = { incoming, headers, parsedBody };
  const bounded = maxBodyBytes === undefined ? undefined : await boundedRequestBody(parts, maxBodyBytes);
  if (bounded instanceof Response) return bounded;
  if (bodyless) return new Request(url, { method, headers, signal });
  const body = bounded === undefined ? requestBody(parts) : bounded;
  // `duplex` is required by Node's fetch for a stream body but missing from the DOM RequestInit type.
  const init: RequestInit & { duplex: 'half' } = { method, headers, signal, body, duplex: 'half' };
  return new Request(url, init);
}

/** A finished plain-text answer; its length is stated, as Express stated it (a stream's is not, so only finished bodies get one). */
function plainText({ status, text }: { status: number; text: string }, { headers = {}, type = 'text/plain; charset=utf-8' }: { headers?: Record<string, string>; type?: string } = {}): Response {
  return new Response(text, { status, headers: { 'content-type': type, 'content-length': String(Buffer.byteLength(text)), ...headers } });
}

const MALFORMED_PATH_TEXT = 'The request address is not valid. A part of it is not valid percent-encoding.';

/** What Express answers an OPTIONS request with when a route owns the path: the allowed methods, as the `Allow` header and as the body. */
function optionsResponse({ allow }: { allow: readonly string[] }): Response {
  const methods = allow.join(',');
  return plainText({ status: 200, text: methods }, { headers: { allow: methods }, type: 'text/html; charset=utf-8' });
}

/** The dispatcher's own answer when no route takes the request (`match` null = no usable URL). */
function unroutedResponse(match: RouteMatch | null): Response {
  if (!match) return plainText({ status: 400, text: 'The request address is not valid. Check the URL and the Host header.' });
  if (match.kind === 'malformed-path') return plainText({ status: 400, text: MALFORMED_PATH_TEXT });
  if (match.kind === 'method-not-allowed') return plainText({ status: 405, text: 'Method Not Allowed' }, { headers: { allow: match.allow.join(', ') } });
  return plainText({ status: 404, text: 'Not Found' });
}

/** A short random reference that ties a caller's 500 to the server's log line; it reveals nothing about the failure. */
function newErrorReference(): string {
  return mintToolErrorId({ randomHex: ({ bytes }) => randomBytes(bytes).toString('hex') });
}

/** The default sink keeps the reference searchable without forwarding exception text.
 * Exceptions can echo credentials. In the old fallback, inspect keeps stack and code, then the
 * shared redactor runs (as adapter.ts once did) with the host's own key shapes added, since only
 * the host knows them. Unknown shapes can survive that redaction. */
function defaultErrorSink(writeError: Logger['error']): (required: UnhandledErrorReport) => void {
  return ({ error, reference }) => {
    writeError({ message: `route handler failed (reference ${reference})` }, { meta: { label: describeErrorForLog({ err: error }) } });
  };
}

function writeSinkFallback(reference: string): void {
  // nothing left to report to
  orFallbackSync({
    work: () => { process.stderr.write(`[@jini-ai/http-kit] the error sink failed; error reference ${reference} was not logged\n`); },
    fallback: undefined,
    step: 'Write HTTP error sink fallback',
  });
}

/**
 * Wraps a sink so it can never throw into the dispatcher: a failing sink would otherwise turn a
 * reported error into a rejected `handle()` (which the Express adapter discards) and skip cutting
 * the connection. The fallback line names only the reference, never the error, so it cannot leak.
 */
function containedSink(sink: (required: UnhandledErrorReport) => void): (required: UnhandledErrorReport) => void {
  return (report) => orFallbackSync(
    { work: () => sink(report), fallback: undefined, step: 'Report unhandled HTTP error' },
    { observe: () => writeSinkFallback(report.reference) },
  );
}

/** The 500 a caller sees: plain words plus a reference they can paste to whoever runs the site. */
function internalErrorResponse(reference: string): Response {
  return plainText({ status: 500, text: `The server could not finish this request. Reference: ${reference}. Try again; if it keeps failing, send this reference to the site's owner.` });
}

/** Records one unhandled failure and returns the reference its caller is shown. Never throws. */
type ReportIncident = (required: { readonly error: unknown; readonly step: string }) => string;

/**
 * Picks the reference source once, at creation: the reporter's ERR- incident ID when one is wired,
 * else a local ERR- reference through the contained sink. Never both, so a failure has one ID.
 */
function incidentSource({ reporter, onUnhandledError, logger }: {
  readonly reporter: NodeDispatcherOptions['reporter'] | undefined; readonly onUnhandledError: NodeDispatcherOptions['onUnhandledError'] | undefined;
  readonly logger: Pick<Logger, 'error'>;
}): ReportIncident {
  if (reporter) return ({ error, step }) => recordHttpFailure({ reporter, error, step });
  const sink = containedSink(onUnhandledError ?? defaultErrorSink(logger.error.bind(logger)));
  return ({ error }) => {
    const reference = newErrorReference();
    sink({ error, reference });
    return reference;
  };
}

interface Dispatch {
  readonly incoming: IncomingMessage;
  readonly out: ServerResponse;
  readonly method: string;
  readonly options: NodeDispatchOptions;
  readonly reportIncident: ReportIncident;
  readonly expressCompatible: boolean;
}

const routeBodyLimit = Symbol('http.maxBodyBytes');
type BoundedHandler = ServerHandler & { readonly [routeBodyLimit]?: number };

function asNodeRoute(route: NodeDispatchRoute): ServerRoute {
  if (route.maxBodyBytes === undefined) return route;
  assertByteLimit({ maxBytes: route.maxBodyBytes });
  const originalHandler = route.handler;
  // The route table snapshots the three portable fields. Carry the limit on this route's own
  // handler so aliases and routes sharing the same callback can still have different limits.
  const handler: BoundedHandler = Object.assign(
    (...args: Parameters<ServerHandler>) => originalHandler(...args),
    { [routeBodyLimit]: route.maxBodyBytes },
  );
  return { ...route, handler };
}

async function runRoute({ dispatch, match, url, signal }: {
  dispatch: Dispatch; match: Extract<RouteMatch, { kind: 'route' }>; url: URL; signal: AbortSignal;
}): Promise<Response> {
  const { incoming, options } = dispatch;
  const address = incoming.socket?.remoteAddress;
  const maxBodyBytes = (match.route.handler as BoundedHandler)[routeBodyLimit];
  const request = await toWebRequest({ incoming, url, signal, parsedBody: options.parsedBody }, { maxBodyBytes });
  if (request instanceof Response) return request;
  return match.route.handler({ request, params: match.params, locals: { ...options.locals }, ...(address ? { client: { address } } : {}) });
}

async function answerHandlerFailure({ dispatch, error }: { dispatch: Dispatch; error: unknown }): Promise<void> {
  const { out, options, reportIncident } = dispatch;
  // Before any head went out the host's own error handler owns this failure, so it is handed over
  // unrecorded: recording here as well would give one failure two incidents.
  if (options.next) {
    options.next(error);
    return;
  }
  // No host handler: the bridge owns both the record and the one plain-words reply that shows its reference.
  const reference = reportIncident({ error, step: 'Handle request' });
  await writeOrCut({ response: internalErrorResponse(reference), out });
}

/** Calls the matched route and writes its answer; a handler failure goes to `next(error)` or a plain 500. */
async function serveRoute(dispatch: Dispatch, { url, match }: { url: URL; match: Extract<RouteMatch, { kind: 'route' }> }): Promise<void> {
  const { out, method, options, reportIncident } = dispatch;
  const lifetime = options.signal ? { signal: options.signal, dispose: () => undefined } : bindNodeResponseLifetime({ out });
  let response: Response;
  try {
    response = await runRoute({ dispatch, match, url, signal: lifetime.signal });
  } catch (error) {
    lifetime.dispose();
    await answerHandlerFailure({ dispatch, error });
    return;
  }
  try {
    // An early 413 must reach the client before Node closes a connection with unread upload data.
    const closeOnError = response.status === 413 && !dispatch.incoming.complete;
    await sendWebResponse({ response, res: out }, { headOnly: method === 'HEAD', closeOnError });
  } catch (error) {
    // Headers are already on the wire, so no error page can follow: cut the connection so the
    // client sees a failed response instead of a silently truncated one. The bridge owns this write,
    // so it records the failure itself, once.
    reportIncident({ error, step: 'Write response' });
    out.destroy();
  } finally {
    lifetime.dispose();
  }
}

function writeOrCut(
  { response, out }: { response: Response; out: ServerResponse },
  { headOnly = false }: { headOnly?: boolean } = {},
): Promise<void> {
  return orFallback(
    { work: () => sendWebResponse({ response, res: out }, { headOnly }), fallback: undefined, step: 'Write dispatcher response' },
    { observe: () => { out.destroy(); } },
  );
}

/** Writes an answer the dispatcher itself chose; a failed write cuts the connection. */
function answerItself({ dispatch, response }: { dispatch: Dispatch; response: Response }): Promise<void> {
  return writeOrCut({ response, out: dispatch.out }, { headOnly: dispatch.method === 'HEAD' });
}

/**
 * The answers an `expressCompatible` dispatcher gives instead of falling through: OPTIONS on a path a route owns, and a 400 for a
 * malformed `:name` segment. `undefined` means "not one of these", and the ordinary fall-through applies.
 */
function expressAnswer({ dispatch, match }: { dispatch: Dispatch; match: RouteMatch | null }): Promise<void> | undefined {
  if (!dispatch.expressCompatible || !match) return undefined;
  if (match.kind === 'method-not-allowed' && dispatch.method === 'OPTIONS') return answerItself({ dispatch, response: optionsResponse({ allow: match.allow }) });
  if (match.kind !== 'malformed-path') return undefined;
  if (!dispatch.options.next) return answerItself({ dispatch, response: unroutedResponse(match) });
  dispatch.options.next(Object.assign(new Error(MALFORMED_PATH_TEXT), { status: 400, statusCode: 400, expose: true, type: 'route.path.invalid' }));
  return Promise.resolve();
}

const METADATA_FAILURE_TEXT = {
  'invalid-target': 'Use a request URL that starts with a single slash and has no fragment.',
  'duplicate-query': 'Each query parameter name may appear only once.',
  'duplicate-header': 'Each request header name may appear only once.',
  'url-too-long': 'The request URL exceeds the character limit.',
  'method-not-allowed': 'This HTTP method is not allowed by the request policy.',
};

function metadataAnswer(failure: Exclude<RequestMetadataResult, { ok: true }>): Response {
  const headers: Record<string, string> = { connection: 'close' };
  if (failure.status === 405) headers.allow = failure.allow.join(', ');
  return plainText({ status: failure.status, text: METADATA_FAILURE_TEXT[failure.reason] }, { headers });
}

/**
 * Creates a dispatcher with an empty route table.
 * @param optional.onUnhandledError - Where a handler failure goes when no `next` was given, with the reference its 500 shows (default: redacted, to stderr).
 * @param optional.logger - Sink for the default error label and incident reference.
 * @param optional.reporter - The host's error reporter; its ERR- IDs replace the 12-hex references (see {@link NodeDispatcherOptions}).
 * @param optional.expressCompatible - Keep Express's answers for path spellings, a bad percent-escape and OPTIONS (see {@link NodeDispatcherOptions}).
 */
export function createNodeDispatcher(
  _required: Record<string, never> = {},
  { onUnhandledError, expressCompatible = false, reporter, metadataPolicy, logger = createConsoleLogger({ prefix: '[@jini-ai/http-kit]' }) }: NodeDispatcherOptions = {},
): NodeDispatcher {
  const table = createRouteTable({}, { lenientPaths: expressCompatible });
  const reportIncident = incidentSource({ reporter, onUnhandledError, logger });
  const dispatch = async (dispatchArgs: Dispatch): Promise<void> => {
    const target = requestTarget({ incoming: dispatchArgs.incoming, origin: dispatchArgs.options.origin });
    const match = target ? table.match({ method: dispatchArgs.method, pathname: target.pathname }) : null;
    if (target && match?.kind === 'route') {
      dispatchArgs.options.onRouteMatch?.({ pattern: match.route.path });
      return serveRoute(dispatchArgs, { url: target.url, match });
    }
    const answer = expressAnswer({ dispatch: dispatchArgs, match });
    if (answer) return answer;
    // Not ours (or no usable URL): the host's own routes and validation decide, as before the dispatcher.
    if (dispatchArgs.options.next) return dispatchArgs.options.next();
    return answerItself({ dispatch: dispatchArgs, response: unroutedResponse(match) });
  };
  return {
    server: { route: (route) => table.route(asNodeRoute(route)) },
    handle({ incoming, out }, options = {}) {
      // The promise never rejects (the Express adapter discards it): anything left is reported and
      // the connection cut. `reportIncident` is contained, and the cut runs even if it were not.
      const request = { incoming, out, method: incoming.method ?? 'GET', options, reportIncident, expressCompatible };
      const admit = async (): Promise<void> => {
        const metadata = metadataPolicy && validateRequestMetadata(incoming, metadataPolicy);
        if (metadata && !metadata.ok) return answerItself({ dispatch: request, response: metadataAnswer(metadata) });
        return dispatch(request);
      };
      return admit().catch((error: unknown) => {
        try {
          reportIncident({ error, step: 'Serve request' });
        } finally {
          out.destroy();
        }
      });
    },
  };
}

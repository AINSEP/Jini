import { request as httpRequest, type ClientRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { isIP } from "node:net";
import { Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

import type { HttpRequest, HttpResponse } from "@jini-ai/core/primitives";
import type { PinnedPeer, PinnedHttpTransport, PinnedHttpBody, StrictPinnedTransport, StrictSend, WireReply } from "@jini-ai/core/contracts/runtime";

/**
 * Dial only the policy-vetted IP, never re-resolve the URL hostname: otherwise DNS rebinding
 * could change the destination between validation and connection. Preserve the original Host
 * authority and hostname TLS SNI for virtual hosting and certificate validation.
 * This raw transport belongs behind the guarded client, which validates each redirect hop.
 * Buffered calls keep their existing ceiling. Streaming calls are bounded by the guarded client.
 */
/** Decoded-byte bound when the caller has not supplied its own response policy. */
const DEFAULT_MAX_BYTES = 100 * 1024 * 1024;

/** Native request effect port; peer pinning and TLS options remain owned by this adapter. */
interface NativeHttpTransportOptions {
  /** Like node:http, invoke onResponse asynchronously, after returning the request handle. */
  request?: (input: { secure: boolean; options: RequestOptions; onResponse: (response: IncomingMessage) => void }, optional?: Record<string, never>) => ClientRequest;
}

/** Request options that pin the connection to the vetted peer while keeping the caller's Host header. */
function buildPinnedRequestOptions(
  { req, peer, url, isHttps, idleTimeoutMs }: { req: HttpRequest; peer: PinnedPeer; url: URL; isHttps: boolean; idleTimeoutMs: number },
): RequestOptions {
  return {
    method: req.method,
    host: peer.ip,
    port: peer.port,
    path: `${url.pathname}${url.search}`,
    headers: { ...req.headers, host: peer.authority },
    // Node's timeout is per-socket inactivity, including the response body. Do not
    // replace it with a timer over total transfer time: active large bodies can be slow.
    timeout: idleTimeoutMs,
    ...(req.signal ? { signal: req.signal } : {}),

    // RFC 6066 forbids IP-literal SNI. Omit the option entirely when no hostname is supplied.
    ...(isHttps && peer.tlsServerName ? { servername: peer.tlsServerName } : {}),
  };
}

/** Read a (possibly compressed) pinned response into memory, enforcing the size cap; settles exactly once. */
function collectPinnedResponse(
  { req, res, clientRequest, resolve, reject }: {
    req: HttpRequest; res: IncomingMessage; clientRequest: () => ClientRequest;
    resolve: (response: HttpResponse) => void; reject: (error: unknown) => void;
  },
): void {

    // HEAD can advertise GET's compression but has no body to decompress.
    const decoded = req.method === "HEAD" ? res : decodeBody(res.headers["content-encoding"], res);
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    let settled = false;
    const finish = (truncated: boolean) => {
      if (settled) return;
      settled = true;
      // Concatenate once: text is a lossy UTF-8 view, while binary consumers retain the same
      // undecoded bytes. Buffer is a Uint8Array, so returning it needs no second byte copy.
      const body = Buffer.concat(chunks);
      chunks.length = 0;
      resolve({
        status: res.statusCode ?? 0,
        headers: flattenHeaders(res.headers),
        setCookies: res.headers["set-cookie"] ?? [],
        bodyText: req.bodyAs === "bytes" ? "" : body.toString("utf8"), bodyBytes: body,
        ...(truncated ? { bodyTruncated: true, bodyBytesTruncated: true } : {}),
      });
    };
    const cap = req.maxResponseBytes ?? DEFAULT_MAX_BYTES;
    decoded.on("data", (chunk: Buffer) => {
      if (settled) return;
      const remaining = cap - totalBytes;
      if (chunk.length > remaining) {
        if (req.maxResponseBytes === undefined) {
          clientRequest().destroy(new Error("response exceeded the absolute size ceiling"));
          return;
        }
        chunks.push(chunk.subarray(0, remaining));
        finish(true);

        decoded.destroy?.();
        res.destroy();
        clientRequest().destroy();
        return;
      }
      totalBytes += chunk.length;
      chunks.push(chunk);
    });
    decoded.on("end", () => finish(false));
    decoded.on("error", reject);
}

export class FetchHttpTransportAdapter implements PinnedHttpTransport {
  constructor(_required: Record<string, never>, private readonly optional: NativeHttpTransportOptions = {}) {}
  private dial({ req, peer, onResponse, reject }: {
    req: HttpRequest; peer: PinnedPeer; onResponse: (res: IncomingMessage) => void; reject: (error: unknown) => void;
  }): ClientRequest {
    const url = new URL(req.url);
    const isHttps = url.protocol === "https:";
    const requestFn = isHttps ? httpsRequest : httpRequest;
    const idleTimeoutMs = req.idleTimeoutMs ?? req.timeoutMs!;

    const options = buildPinnedRequestOptions({ req, peer, url, isHttps, idleTimeoutMs });

    const clientRequest = this.optional.request
      ? this.optional.request({ secure: isHttps, options, onResponse }, {})
      : requestFn(options, onResponse);

    clientRequest.on("timeout", () => {
      clientRequest.destroy(new Error(`request timed out after ${idleTimeoutMs}ms`));
    });
    clientRequest.on("error", reject);

    if (req.body !== undefined) clientRequest.write(req.body);
    clientRequest.end();
    return clientRequest;
  }

  async requestPinned({ request: req, peer }: { request: HttpRequest; peer: PinnedPeer }): Promise<HttpResponse> {
    return new Promise<HttpResponse>((resolve, reject) => {
      const onResponse = (res: IncomingMessage) => collectPinnedResponse({ req, res, clientRequest: () => clientRequest, resolve, reject });
      const clientRequest = this.dial({ req, peer, onResponse, reject });
    });
  }

  async openPinned({ request: req, peer }: { request: HttpRequest; peer: PinnedPeer }): Promise<PinnedHttpBody> {
    return new Promise<PinnedHttpBody>((resolve, reject) => {
      const clientRequest = this.dial({ req, peer, reject, onResponse: res => {
        // Decode on demand, rather than collecting the response before a consumer is ready.
        const decoded = decodeBody(res.headers['content-encoding'], res);
        if (decoded !== res) res.on('error', error => decoded.destroy?.(error));
        // Redirect and cancellation may close without iterating. Observe stream errors in that case too.
        decoded.on('error', reject);
        resolve({ status: res.statusCode ?? 0, headers: flattenHeaders(res.headers),
          body: (async function* () {
            for await (const chunk of decoded) yield typeof chunk === 'string' ? Buffer.from(chunk) : chunk as Uint8Array;
          })(), close() { decoded.destroy?.(); res.destroy(); clientRequest.destroy(); },
        });
      } });
    });
  }
}

function decodeBody(
  contentEncoding: string | undefined,
  stream: NodeJS.ReadableStream
): NodeJS.ReadableStream & { destroy?: (error?: Error) => void } {
  switch (contentEncoding) {
    case "gzip":
      return stream.pipe(createGunzip());
    case "deflate":
      return stream.pipe(createInflate());
    case "br":
      return stream.pipe(createBrotliDecompress());
    default:
      return stream;
  }
}

function flattenHeaders(headers: Record<string, string | string[] | undefined>): Record<string, string> {
  const flat: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    flat[key] = Array.isArray(value) ? value.join(", ") : value;
  }
  return flat;
}


/** Connect a fresh TLS socket directly to the vetted peer and collect only complete responses. */
export function createStrictPinnedTransport(): StrictPinnedTransport {
  return { sendOnce: sendStrictPinned };
}

function assertStrictUpload(request: StrictSend): void {
  const { upload, encoded, decoded } = request.limits;
  for (const value of [upload, encoded, decoded, request.timeoutMs]) {
    // A missing or unbounded ceiling would bypass the corresponding byte or lifetime check.
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error("Invalid strict request limit.");
  }
  const { bytes, headers } = request;
  // Even direct transport callers must declare the exact bytes framed by the final headers.
  if (bytes.byteLength > upload || headers["content-length"] !== String(bytes.byteLength)) {
    throw new Error("Invalid strict HTTP upload length.");
  }
  assertStrictFraming(request);
}

function assertStrictFraming({ method, headers, bytes }: StrictSend): void {
  // Case folding after signing could merge distinct keys and change the wire headers.
  if (Object.keys(headers).some((key) => key !== key.toLowerCase())) {
    throw new Error("Strict HTTP headers must be lowercase.");
  }
  // CONNECT and Upgrade switch off the HTTP message framing this adapter enforces.
  if (method !== method.toUpperCase() || method === "CONNECT" || "upgrade" in headers || "transfer-encoding" in headers) {
    throw new Error("Invalid strict HTTP request framing.");
  }
  // Bodyless methods cannot carry an upload through this port.
  if ((method === "GET" || method === "HEAD") && bytes.byteLength !== 0) {
    throw new Error("Invalid strict HTTP upload method.");
  }
}

function strictSocketOptions(request: StrictSend, peer: PinnedPeer): RequestOptions {
  const url = new URL(request.url);
  // The guard supplies a serialized URL and a numeric peer, both fixed before authorization.
  const hasUserinfo = Boolean(url.username || url.password);
  if (url.protocol !== "https:" || url.href !== request.url || url.href.includes("#") || hasUserinfo) {
    throw new Error("Invalid strict HTTPS target.");
  }
  if (!isIP(peer.ip) || request.headers.host !== url.host || peer.authority !== url.host || request.redirect !== "error") {
    throw new Error("Invalid strict HTTP peer or redirect mode.");
  }
  return {
    agent: false,
    host: peer.ip,
    port: peer.port,
    servername: peer.tlsServerName,
    method: request.method,
    // Slicing the serialized authority preserves query order and even an empty query marker.
    path: url.href.slice(url.origin.length),
    headers: request.headers,
    setDefaultHeaders: false,
    signal: request.signal,
  };
}

export function startStrictTimer(timeoutMs: number, expire: () => void): () => void {
  const deadline = performance.now() + timeoutMs;
  let timer: ReturnType<typeof setTimeout>;
  function arm() {
    const remaining = deadline - performance.now();
    // Node clamps out-of-range timer delays to 1 ms. Long valid budgets need multiple slices.
    if (remaining <= 0) {
      expire();
      return;
    }
    timer = setTimeout(arm, Math.min(Math.ceil(remaining), 2_147_483_647));
    timer.unref();
  }
  arm();
  return () => clearTimeout(timer);
}

async function sendStrictPinned(request: StrictSend, peer: PinnedPeer): Promise<WireReply> {
  request.signal.throwIfAborted();
  assertStrictUpload(request);
  const options = strictSocketOptions(request, peer);
  const body = Buffer.from(request.bytes);
  const responsePolicy = { method: request.method, signal: request.signal, limits: { ...request.limits } };
  let stopTimer: (() => void) | undefined;
  try {
    return await new Promise<WireReply>((resolve, reject) => {
      const client = httpsRequest(options, (response) => {
        void collectStrictResponse(responsePolicy, response).then(resolve, (error: unknown) => {
          response.destroy();
          client.destroy();
          reject(error);
        });
      });
      client.once("error", reject);
      client.once("upgrade", (_response, socket) => {
        // An upgraded stream has no bounded HTTP response body and is never handed to callers.
        socket.destroy();
        reject(new Error("HTTP upgrade refused."));
      });
      stopTimer = startStrictTimer(request.timeoutMs, () => client.destroy(new Error("Strict HTTP request timed out.")));
      client.end(body);
    });
  } finally {
    stopTimer?.();
  }
}

function responseDecoder(encoding: string | undefined): Transform | undefined {
  switch (encoding?.trim().toLowerCase()) {
    case undefined:
    case "identity": return undefined;
    case "gzip": return createGunzip();
    case "deflate": return createInflate();
    case "br": return createBrotliDecompress();
    // Treat unrecognized or stacked codings as unsupported instead of counting them as decoded.
    default: throw new Error("Unsupported response content encoding.");
  }
}

function countStrictBytes(cap: number): Transform {
  let total = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      total += chunk.byteLength;
      // Reject before forwarding the excess to the decoder or collector.
      if (total > cap) {
        done(new Error("Encoded response exceeded the byte limit."));
        return;
      }
      done(null, chunk);
    },
  });
}

function strictResponseCollector(cap: number) {
  const chunks: Buffer[] = [];
  let total = 0;
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      total += chunk.byteLength;
      // Decoded bytes can exceed the encoded cap through compression expansion.
      if (total > cap) {
        done(new Error("Decoded response exceeded the byte limit."));
        return;
      }
      chunks.push(chunk);
      done();
    },
  });
  return { stream, bytes: () => Buffer.concat(chunks, total) };
}

async function collectStrictResponse(request: Pick<StrictSend, "method" | "signal" | "limits">, response: IncomingMessage): Promise<WireReply> {
  const status = response.statusCode!;
  // Refuse every 3xx immediately, including statuses outside the legacy redirect list.
  if (status >= 300 && status < 400) throw new Error("HTTP redirect refused.");
  const { limits, signal } = request;
  const noBody = request.method === "HEAD" || status === 204;
  const length = response.headers["content-length"];
  // HEAD advertises representation metadata, which does not count toward response reads.
  if (!noBody && length !== undefined && Number(length) > limits.encoded) {
    throw new Error("Encoded response exceeded the byte limit.");
  }
  const encoded = countStrictBytes(limits.encoded);
  const decoded = noBody ? undefined : responseDecoder(response.headers["content-encoding"]);
  const collector = strictResponseCollector(limits.decoded);
  // Run the decoder only for a body with an explicit supported content coding.
  const stages = decoded ? [response, encoded, decoded, collector.stream] : [response, encoded, collector.stream];
  await pipeline(stages, { signal });
  // An early socket close must never be interpreted as a successfully completed message.
  if (!response.complete) throw new Error("Incomplete HTTP response.");
  return { status, bytes: collector.bytes() };
}

import { request as httpRequest, type ClientRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

import type { HttpRequest, HttpResponse } from "@jini-ai/core/primitives";
import type { PinnedPeer, PinnedHttpTransport, PinnedHttpBody } from "@jini-ai/core/contracts/runtime";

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

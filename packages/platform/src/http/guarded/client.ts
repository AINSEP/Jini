// Policy refusals use EgressRefusedError; DNS, connection and transport failures retain their
// own errors because they are operational failures, not decisions that a different URL fixes.
import { classifyIpAddress } from "../../net/address.js";
import { isLoopbackHostname } from "@jini-ai/core/net";
import { effectivePort } from "../../core/effective-port.js";
import { FetchTimeoutError } from "../../fetch-with-timeout.js";
import { isIP } from "node:net";
import { validateHeaderName, validateHeaderValue } from "node:http";

import { EgressRefusedError } from "./errors.js";
import { startStrictTimer } from "./transport.fetch.js";
import type { HttpClientPort } from "@jini-ai/core/primitives";
import type { EgressPolicy, PinnedHttpTransport, PinnedHttpBody, DnsResolver, GuardedHttpRequired, PinnedPeer, StrictGuard, StrictPinnedTransport, StrictSend, WireMessage } from "@jini-ai/core/contracts/runtime";
import type { HttpRequest, HttpResponse, RequestRedirect } from "@jini-ai/core/primitives";

const CROSS_ORIGIN_HEADERS: ReadonlySet<string> = new Set(["accept", "accept-language", "user-agent"]);

// HTTP header names are case-insensitive; preserve the caller's explicit User-Agent in any casing.
function hasUserAgentHeader(headers: Readonly<Record<string, string>>): boolean {
  return Object.keys(headers).some((key) => key.toLowerCase() === "user-agent");
}

function withDefaultUserAgent(headers: Readonly<Record<string, string>>, userAgent: string): Record<string, string> {
  if (hasUserAgentHeader(headers)) return { ...headers };
  return { ...headers, "User-Agent": userAgent };
}

function isCrossOrigin(a: URL, b: URL): boolean {
  return a.protocol !== b.protocol || a.hostname !== b.hostname || a.port !== b.port;
}

function assertAllowedTarget(url: URL, policy: EgressPolicy): void {
  if (!policy.allowedSchemes.includes(url.protocol.replace(":", ""))) {
    const message = `scheme '${url.protocol}' is not in the allowed egress schemes`;
    throw new EgressRefusedError({ message }, { callerSafeMessage: message });
  }
  if (url.username || url.password) {
    const message = "credentials embedded in the target URL are not allowed";
    throw new EgressRefusedError({ message }, { callerSafeMessage: message });
  }
}

// WHATWG URL.hostname brackets IPv6 literals; IP classification, DNS and allowlists use bare IPs.
function stripIpv6Brackets(hostname: string): string {
  if (hostname.startsWith("[") && hostname.endsWith("]")) return hostname.slice(1, -1);
  return hostname;
}

// IP literals resolve to themselves and must not depend on a DNS lookup.
async function resolveHostAddresses(hostname: string, dns: DnsResolver): Promise<string[]> {
  const literal = stripIpv6Brackets(hostname);
  if (isIP(literal) !== 0) return [literal];
  return [...await dns.resolve({ hostname })];
}

/** Validate every resolved peer, allowing loopback only for an explicitly configured origin.
 * Keep the resolved IP in internal diagnostics only; the caller-safe refusal must not disclose it.
 * @throws EgressRefusedError before any connection for a denied or mixed DNS answer.
 * @complexity O(a + o) time for a addresses and o configured origins, O(1) space.
 */
function assertNoPrivateAddress({ url, addresses, policy }: { url: URL; addresses: readonly string[]; policy: EgressPolicy }, _options = {}): void {
  const hostname = url.hostname;
  const allowLoopback = isLoopbackHostname({ hostname }) && (policy.loopbackOriginAllowlist?.includes(url.origin) ?? false);
  for (const address of addresses) {
    const addressClass = classifyIpAddress({ ip: address });
    if (allowLoopback && addressClass === "loopback") continue;
    if (addressClass !== "public") {
      throw new EgressRefusedError({ message: `egress to '${hostname}' (${address}) rejected: resolved address is ${addressClass}` }, {
        callerSafeMessage: `egress to '${hostname}' rejected: resolved address is ${addressClass}`,
      });
    }
  }
}

async function resolvePinnedPeer(url: URL, policy: EgressPolicy, dns: DnsResolver): Promise<PinnedPeer> {
  assertAllowedTarget(url, policy);

  const port = effectivePort({ url });

  const hostname = stripIpv6Brackets(url.hostname);
  const isDevAllowlisted = policy.devHostAllowlist.includes(hostname);

  const addresses = await resolveHostAddresses(url.hostname, dns);
  if (addresses.length === 0) {
    throw new Error(`could not resolve any address for host '${url.hostname}'`);
  }

  if (policy.denyPrivateAddresses && !isDevAllowlisted) {
    assertNoPrivateAddress({ url, addresses, policy });
  }

  return {
    ip: addresses[0]!,
    port,
    authority: url.host,

    // RFC 6066 section 3: SNI names a hostname, never an IP literal of either family.
    tlsServerName: isIP(hostname) === 0 ? url.hostname : undefined,
  };
}

function withCrossOriginHeaders(headers: Readonly<Record<string, string>>): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!CROSS_ORIGIN_HEADERS.has(key.toLowerCase())) continue;
    next[key] = value;
  }
  return next;
}

function capBody(bodyText: string, maxBytes: number): string {
  const buffer = Buffer.from(bodyText, "utf8");
  if (buffer.byteLength <= maxBytes) return bodyText;
  return buffer.subarray(0, maxBytes).toString("utf8");
}

// Cap text and raw bytes independently: invalid UTF-8 bytes become three-byte U+FFFD characters,
// so a complete binary body can have a decoded text representation that crosses the cap.
// The byte-specific flag prevents falsely treating that complete file as corrupt; the coarse
// bodyTruncated flag remains the OR for callers that consume text.
function capResponse({ response, maxBytes, bodyAs }: { response: HttpResponse; maxBytes: number; bodyAs: HttpRequest["bodyAs"] }): HttpResponse {
  const bodyText = bodyAs === "bytes" ? "" : capBody(response.bodyText, maxBytes);
  const bytes = response.bodyBytes;
  const bytesOverCap = bytes !== undefined && bytes.byteLength > maxBytes;

  // A producer's coarse flag names no shape and counts against both unless its byte flag says
  // otherwise; assuming complete bytes from an unspecified truncation signal risks corruption.
  const producerTruncated = response.bodyTruncated === true;
  const bytesTruncated = bytesOverCap || (response.bodyBytesTruncated ?? producerTruncated);
  return {
    ...response,
    bodyText,
    ...(bytes !== undefined
      ? { bodyBytes: bytesOverCap ? bytes.subarray(0, maxBytes) : bytes, bodyBytesTruncated: bytesTruncated }
      : {}),
    bodyTruncated: (bodyAs !== "bytes" && bodyText !== response.bodyText) || bytesOverCap || producerTruncated,
  };
}

const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** Per-client collaborators and the per-call redirect mode, fixed for every hop of one send. */
interface HopContext { transport: PinnedHttpTransport; policy: EgressPolicy; dns: DnsResolver; redirect: RequestRedirect }

async function sendWithPolicy({ hop, request, redirectsFollowed }: { hop: HopContext; request: HttpRequest; redirectsFollowed: number }, _options: Record<string, never> = {}): Promise<HttpResponse> {
  const url = new URL(request.url);
  const response = await sendOneHop({ hop, request, url });
  const nextRequest = followableRedirect({ hop, request, url, response, redirectsFollowed });
  if (!nextRequest) return response;
  return sendWithPolicy({ hop, request: nextRequest, redirectsFollowed: redirectsFollowed + 1 });
}

function boundRequest({ request, policy }: { request: HttpRequest; policy: EgressPolicy }, _options: Record<string, never> = {}): HttpRequest {
  return {
    ...request,
    // The policy timeout is a ceiling: callers may choose a shorter idle budget, never a longer one.
    // Keep the legacy alias synchronized for host transport adapters. Activity resets
    // Node's socket timer; a large progressing body must not spend a wall-clock budget.
    idleTimeoutMs: Math.min(request.idleTimeoutMs ?? request.timeoutMs!, policy.connectTimeoutMs),
    timeoutMs: Math.min(request.idleTimeoutMs ?? request.timeoutMs!, policy.connectTimeoutMs),
    maxResponseBytes: Math.min(request.maxResponseBytes ?? Infinity, policy.maxResponseBytes, policy.maxDecompressedBytes),
  };
}

async function sendOneHop({ hop, request, url }: { hop: HopContext; request: HttpRequest; url: URL }, _options: Record<string, never> = {}): Promise<HttpResponse> {
  request.signal?.throwIfAborted();
  const peer = await resolveBeforeDeadline(resolvePinnedPeer(url, hop.policy, hop.dns), request.signal);
  request.signal?.throwIfAborted();

  const boundedRequest = boundRequest({ request, policy: hop.policy });
  const response = await resolveBeforeDeadline(hop.transport.requestPinned({ request: boundedRequest, peer }), request.signal);

  const effectiveCap = Math.min(request.maxResponseBytes ?? Infinity, hop.policy.maxResponseBytes, hop.policy.maxDecompressedBytes);

  // Record the normalized URL actually resolved and pinned, not the caller's original spelling.
  // A followed redirect returns the deeper hop's response, including that hop's finalUrl.
  const cappedResponse: HttpResponse = { ...capResponse({ response, maxBytes: effectiveCap, bodyAs: request.bodyAs }), finalUrl: url.href };

  // A refused redirect is a policy decision like a refused address, so it carries the same type.
  // The text names no Location target, which may be private, so both messages can share it.
  if (hop.redirect === "error" && REDIRECT_STATUSES.has(cappedResponse.status)) {
    const message = "redirect response refused by the request's redirect policy";
    throw new EgressRefusedError({ message }, { callerSafeMessage: message });
  }
  return cappedResponse;
}

/** The next hop's request when this response is a redirect the policy follows, else undefined. */
function followableRedirect(
  { hop, request, url, response, redirectsFollowed }: { hop: HopContext; request: HttpRequest; url: URL; response: Pick<PinnedHttpBody, 'status' | 'headers'>; redirectsFollowed: number },
  _options: Record<string, never> = {},
): HttpRequest | undefined {
  // Follow GET only even when the policy allows redirects: 307/308 preserve method and body,
  // so following a mutating request would replay a write and leak its body to an unchosen target.
  // With follow policy, a non-GET redirect stays a raw response rather than a target refusal.
  const canFollowRedirect =
    hop.redirect === "follow" && request.method === "GET" && REDIRECT_STATUSES.has(response.status) && redirectsFollowed < hop.policy.maxRedirects;
  if (!canFollowRedirect) return undefined;

  const location = response.headers.location ?? response.headers.Location;
  if (!location) return undefined;

  const nextUrl = new URL(location, url);
  // Cross-origin hops must not inherit authorization or cookies entrusted to the original origin.
  // Custom headers can carry credentials too; forward only the explicit noncredential allowlist.
  const nextHeaders = isCrossOrigin(url, nextUrl)
    ? withCrossOriginHeaders(request.headers)
    : request.headers;
  return { ...request, url: nextUrl.toString(), headers: nextHeaders };
}

function assertPositiveLimit(
  { value, name }: { value: number | undefined; name: string },
  _options: Record<string, never> = {},
): void {
  if (!Number.isSafeInteger(value) || value! <= 0) throw new TypeError(`${name} must be a positive safe integer`);
}

function assertRequestLimits({ request }: { request: HttpRequest }, _options: Record<string, never> = {}): void {
  assertPositiveLimit({
    value: request.idleTimeoutMs ?? request.timeoutMs,
    name: request.idleTimeoutMs === undefined ? "timeoutMs" : "idleTimeoutMs",
  });
  if (request.totalDeadlineMs !== undefined) assertPositiveLimit({ value: request.totalDeadlineMs, name: "totalDeadlineMs" });
  if (request.maxResponseBytes !== undefined) assertPositiveLimit({ value: request.maxResponseBytes, name: "maxResponseBytes" });
}

function assertStreamingRequest({ request }: { request: HttpRequest }): void {
  assertRequestLimits({ request });
  if (request.method !== 'GET' || request.body !== undefined) throw new TypeError('Streaming requires a bodyless GET.');
}

function composeRequestSignal(
  { caller, deadline }: { caller: AbortSignal | undefined; deadline: AbortSignal | undefined },
  _options: Record<string, never> = {},
): AbortSignal | undefined {
  return caller && deadline ? AbortSignal.any([caller, deadline]) : caller ?? deadline;
}

/** Builds an adapter-friendly outbound port. Every hop is resolved, checked, and pinned before I/O.
 * Socket idle time is bounded on every hop. An optional totalDeadlineMs includes DNS,
 * redirect hops and decoded body reads; it is never inferred from the idle budget.
 */
export type GuardedDownloadBody = Omit<PinnedHttpBody, 'close'> & { finalUrl: string; signal: AbortSignal | undefined };
export interface StreamingGuardedHttpClient extends HttpClientPort {
  withBody<T>(input: { request: HttpRequest; consume: (body: GuardedDownloadBody) => Promise<T> }, options?: { redirect?: RequestRedirect }): Promise<T>;
}

async function* boundedBody(body: AsyncIterable<Uint8Array>, cap: number, signal?: AbortSignal) {
  let bytes = 0;
  for await (const chunk of body) {
    signal?.throwIfAborted();
    bytes += chunk.byteLength;
    if (bytes > cap) throw new Error('Response exceeded the size limit.');
    yield chunk;
  }
  signal?.throwIfAborted();
}

async function withPinnedBody<T>({ hop, request, consume, redirectsFollowed }: {
  hop: HopContext; request: HttpRequest; consume: (body: GuardedDownloadBody) => Promise<T>; redirectsFollowed: number;
}): Promise<T> {
  if (!hop.transport.openPinned) throw new Error('The guard has no streaming transport.');
  const url = new URL(request.url);
  const { signal } = request;
  signal?.throwIfAborted();
  const peer = await resolveBeforeDeadline(resolvePinnedPeer(url, hop.policy, hop.dns), signal);
  signal?.throwIfAborted();
  const bounded = boundRequest({ request, policy: hop.policy });
  const response = await hop.transport.openPinned({ request: bounded, peer });
  let next: HttpRequest | undefined;
  try {
    signal?.throwIfAborted();
    if (hop.redirect === 'error' && REDIRECT_STATUSES.has(response.status)) {
      const message = 'redirect response refused by the request\'s redirect policy';
      throw new EgressRefusedError({ message }, { callerSafeMessage: message });
    }
    next = followableRedirect({ hop, request, url, response, redirectsFollowed });
    if (!next) return await consume({ status: response.status, headers: response.headers, finalUrl: url.href, signal,
      body: boundedBody(response.body, bounded.maxResponseBytes!, signal) });
  } finally { response.close(); }
  return withPinnedBody({ hop, request: next, consume, redirectsFollowed: redirectsFollowed + 1 });
}

export function createHttpClient(required: GuardedHttpRequired): StreamingGuardedHttpClient {
  const { transport, policy, dns, clock, userAgent } = required;
  if (!userAgent.trim()) throw new TypeError("userAgent is required");
  for (const value of [policy.connectTimeoutMs, policy.maxResponseBytes, policy.maxDecompressedBytes]) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError("policy time and byte limits must be positive safe integers");
  }
  if (!Number.isSafeInteger(policy.maxRedirects) || policy.maxRedirects < 0) throw new TypeError("maxRedirects must be a nonnegative safe integer");
  return { async send({ request }, { redirect = "follow" } = {}): Promise<HttpResponse> {
    assertRequestLimits({ request });
    const deadline = request.totalDeadlineMs === undefined ? undefined : clock.timeoutSignal({ timeoutMs: request.totalDeadlineMs });
    const signal = composeRequestSignal({ caller: request.signal, deadline });
    try {
      return await sendWithPolicy({ hop: { transport, policy, dns, redirect }, request: { ...request, ...(signal === undefined ? {} : { signal }), headers: withDefaultUserAgent(request.headers, userAgent) }, redirectsFollowed: 0 });
    } catch (error) {
      if (deadline?.aborted && !request.signal?.aborted) throw new FetchTimeoutError(request.url, request.totalDeadlineMs!);
      throw error;
    }
  }, async withBody({ request, consume }, { redirect = 'follow' } = {}) {
    assertStreamingRequest({ request });
    const deadline = request.totalDeadlineMs === undefined ? undefined : clock.timeoutSignal({ timeoutMs: request.totalDeadlineMs });
    const signal = composeRequestSignal({ caller: request.signal, deadline });
    try {
      return await withPinnedBody({ hop: { transport, policy, dns, redirect }, request: {
        ...request, ...(signal === undefined ? {} : { signal }), headers: withDefaultUserAgent(request.headers, userAgent),
      }, redirectsFollowed: 0, consume });
    } catch (error) {
      if (deadline?.aborted && !request.signal?.aborted) throw new FetchTimeoutError(request.url, request.totalDeadlineMs!);
      throw error;
    }
  } };
}

async function resolveBeforeDeadline<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_resolve, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    })]);
  } finally { if (abort) signal.removeEventListener("abort", abort); }
}

type StrictGuardDeps = Omit<GuardedHttpRequired, "transport"> & {
  transport: StrictPinnedTransport;
  maxUploadBytes: number;
  authHeaderNames?: readonly string[];
};

const STRICT_FRAMING_HEADERS = Object.freeze([
  "host", "content-length", "transfer-encoding", "connection", "trailer",
  "te", "upgrade", "expect", "keep-alive", "proxy-connection", "content-encoding",
]);
const STRICT_CALLER_CREDENTIALS = Object.freeze(["authorization", "cookie", "proxy-authorization"]);

function strictRefusal(message: string): EgressRefusedError {
  return new EgressRefusedError({ message }, { callerSafeMessage: message });
}

function strictAuthNames(names: readonly string[]): Set<string> {
  const normalized = new Set<string>();
  for (const raw of names) {
    const name = raw.toLowerCase();
    validateHeaderName(name);
    // Authorization cannot gain control of framing or match headers by wildcard.
    if (name.includes("*") || STRICT_FRAMING_HEADERS.includes(name) || name === "user-agent") {
      throw strictRefusal("Invalid strict authentication header configuration.");
    }
    normalized.add(name);
  }
  return normalized;
}

function checkedStrictHeader(name: string, value: string): string {
  try {
    validateHeaderName(name);
    validateHeaderValue(name, value);
  } catch {
    // Node's validation errors can contain untrusted names or secret values.
    throw strictRefusal("Invalid strict HTTP header.");
  }
  // Node permits HTAB in field values. Strict signing rejects every control character.
  if (typeof value !== "string" || /[\x00-\x1f\x7f]/.test(value)) {
    throw strictRefusal("Invalid strict HTTP header.");
  }
  return value.trim();
}

function strictCallerHeaders(request: StrictSend, url: URL, authNames: Set<string>, userAgent: string): Record<string, string> {
  const headers: Record<string, string> = Object.create(null);
  for (const [raw, value] of Object.entries(request.headers)) {
    const name = raw.toLowerCase();
    // Reject collisions before folding names or generating the signed framing fields.
    if (name in headers || authNames.has(name) || STRICT_FRAMING_HEADERS.includes(name) || STRICT_CALLER_CREDENTIALS.includes(name)) {
      throw strictRefusal("Caller header refused by strict HTTP policy.");
    }
    headers[name] = checkedStrictHeader(name, value);
  }
  headers["user-agent"] ??= checkedStrictHeader("user-agent", userAgent);
  headers.host = url.host;
  headers["content-length"] = String(request.bytes.byteLength);
  return headers;
}

function strictTarget(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    // URL parsing can include the supplied target in its own exception.
    throw strictRefusal("Invalid strict HTTPS target.");
  }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw strictRefusal("Strict HTTP requires HTTPS without embedded credentials.");
  }
  url.hash = "";
  return url;
}

function strictMethod(request: StrictSend): string {
  const method = request.method.toUpperCase();
  // Only HTTP token methods that retain ordinary request framing can be signed.
  if (!/^[!#$%&'*+.^_`|~0-9A-Z-]+$/.test(method) || method === "CONNECT") {
    throw strictRefusal("Invalid strict HTTP method.");
  }
  if ((method === "GET" || method === "HEAD") && request.bytes.byteLength !== 0) {
    throw strictRefusal("Strict HTTP method does not permit an upload.");
  }
  return method;
}

function validateStrictSignerCopy(copy: WireMessage, request: StrictSend): void {
  // Signer mutation may indicate it signed a different message, even though it owns only a copy.
  if (copy.method !== request.method || copy.url !== request.url ||
      !(copy.bytes instanceof Uint8Array) || !Buffer.from(copy.bytes).equals(request.bytes)) {
    throw strictRefusal("Strict HTTP signer modified the request.");
  }
  if (!copy.headers || typeof copy.headers !== "object") throw strictRefusal("Strict HTTP signer modified the request headers.");
  const entries = Object.entries(copy.headers);
  if (entries.length !== Object.keys(request.headers).length ||
      entries.some(([name, value]) => request.headers[name] !== value)) {
    throw strictRefusal("Strict HTTP signer modified the request headers.");
  }
}

function strictSignerHeaders(signed: Readonly<Record<string, string>>, authNames: Set<string>, request: StrictSend): Record<string, string> {
  // Untyped adapters must still return a header record; an empty array cannot authorize a request.
  if (!signed || typeof signed !== "object" || Array.isArray(signed)) throw strictRefusal("Invalid strict HTTP signer headers.");
  // Keep signer headers separate until wire assembly so their names identify the fields to redact.
  const signerHeaders: Record<string, string> = Object.create(null);
  for (const [raw, value] of Object.entries(signed)) {
    const name = raw.toLowerCase();
    // Signers cannot widen the allowlist or replace an already finalized field.
    if (!authNames.has(name) || name in signerHeaders || name in request.headers) {
      throw strictRefusal("Signer header refused by strict HTTP policy.");
    }
    signerHeaders[name] = checkedStrictHeader(name, value);
  }
  return signerHeaders;
}

function strictLimits(required: StrictGuardDeps, request: StrictSend): StrictSend["limits"] {
  assertPositiveLimit({ name: "timeoutMs", value: request.timeoutMs });
  const { upload, encoded, decoded } = request.limits;
  // Check the declared fields even for inputs supplied outside the typed port.
  assertPositiveLimit({ name: "upload", value: upload });
  assertPositiveLimit({ name: "encoded", value: encoded });
  assertPositiveLimit({ name: "decoded", value: decoded });
  return {
    upload: Math.min(upload, required.maxUploadBytes),
    encoded: Math.min(encoded, required.policy.maxResponseBytes),
    decoded: Math.min(decoded, required.policy.maxDecompressedBytes),
  };
}

function prepareStrictSend(required: StrictGuardDeps, request: StrictSend, url: URL, authNames: Set<string>): StrictSend {
  const limits = strictLimits(required, request);
  // Snapshot only after checking the cap, before DNS or authorization can yield to the caller.
  if (request.redirect !== "error" || !(request.bytes instanceof Uint8Array) || request.bytes.byteLength > limits.upload) {
    throw strictRefusal("Invalid strict HTTP upload or redirect mode.");
  }
  return {
    method: strictMethod(request),
    url: url.href,
    headers: strictCallerHeaders(request, url, authNames, required.userAgent),
    bytes: new Uint8Array(request.bytes),
    limits,
    redirect: "error",
    signal: request.signal,
    timeoutMs: request.timeoutMs,
  };
}

function strictDeadline(clock: GuardedHttpRequired["clock"], timeoutMs: number) {
  // Use the host clock for short deadlines and the pinned transport's sliced timer for long ones.
  if (timeoutMs <= 2_147_483_647) return { signal: clock.timeoutSignal({ timeoutMs }), stop: () => {} };
  const controller = new AbortController();
  const stop = startStrictTimer(timeoutMs, () => controller.abort(strictRefusal("Strict HTTP request timed out.")));
  return { signal: controller.signal, stop };
}

function strictDns(resolver: DnsResolver): DnsResolver {
  return { async resolve(query) {
    const addresses = await resolver.resolve(query);
    // A malformed resolver result cannot designate the numeric peer that will be dialed.
    if (addresses.some((address) => isIP(address) === 0)) throw strictRefusal("Invalid strict HTTP peer.");
    return addresses;
  } };
}

/** Authorize a canonical, bounded HTTPS message only after pinning its vetted peer. */
export function createStrictGuard(required: StrictGuardDeps): StrictGuard {
  assertPositiveLimit({ name: "maxUploadBytes", value: required.maxUploadBytes });
  assertPositiveLimit({ name: "maxResponseBytes", value: required.policy.maxResponseBytes });
  assertPositiveLimit({ name: "maxDecompressedBytes", value: required.policy.maxDecompressedBytes });
  // Refuse legacy adapters at composition time, before authorization can resolve any secrets.
  if (typeof required.transport?.sendOnce !== "function") throw strictRefusal("Strict HTTP requires a pinned single-send transport.");
  const authNames = strictAuthNames(required.authHeaderNames ?? ["authorization"]);
  const dns = strictDns(required.dns);
  return { async send(request, authorize) {
    request.signal.throwIfAborted();
    const url = strictTarget(request.url);
    const final = prepareStrictSend(required, request, url, authNames);
    const deadline = strictDeadline(required.clock, final.timeoutMs);
    const signal = AbortSignal.any([final.signal, deadline.signal]);
    try {
      signal.throwIfAborted();
      const peer = await resolveBeforeDeadline(resolvePinnedPeer(url, required.policy, dns), signal);
      signal.throwIfAborted();
      const copy: WireMessage = { method: final.method, url: final.url, headers: { ...final.headers }, bytes: final.bytes.slice() };
      const signed = await resolveBeforeDeadline(authorize(copy), signal);
      validateStrictSignerCopy(copy, final);
      const signerHeaders = strictSignerHeaders(signed, authNames, final);
      signal.throwIfAborted();
      const reply = await resolveBeforeDeadline(required.transport.sendOnce({
        ...final, signal, headers: { ...final.headers, ...signerHeaders },
      }, peer), signal);
      signal.throwIfAborted();
      return reply;
    } finally {
      deadline.stop();
    }
  } };
}

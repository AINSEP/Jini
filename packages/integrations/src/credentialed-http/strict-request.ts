import { validateHeaderName, validateHeaderValue } from "node:http";
import type { StrictGuard, StrictSend, WireLimits, WireMessage, WireReply } from "@jini-ai/core/contracts/runtime";
import { isNonArrayRecord } from "@jini-ai/core/records";
import { nowIso } from "@jini-ai/core/primitives";
import {
  allowedOriginsFor, auditEntry, buildAuthorizationHeader, buildExecutedResult, buildResponseSecrets,
  CredentialedRequestTransportError, CredentialedRequestValidationError, CredentialNotFoundError,
  parseRequestUrl, requireLabel, validateHeaderEntry, validateMethod,
  type CredentialedRequestDeps, type CredentialedRequestExecutedResult,
  type MakeCredentialedRequestInput, type ResponseRedaction,
} from "./credentialed-request.js";
import type { CredentialTarget, ResolvedCredential } from "./ports.js";

export type Upload = string | Uint8Array | AsyncIterable<Uint8Array>;

export type StrictCredentialDeps = Omit<CredentialedRequestDeps, "httpClient"> & {
  guard: StrictGuard;
  limits: WireLimits;
  timeoutMs: number;
  sign?(credential: ResolvedCredential, message: WireMessage): Promise<Readonly<Record<string, string>>>;
};

type StrictRequestOptions = {
  body?: Upload;
  headers?: Readonly<Record<string, string>>;
  signal: AbortSignal;
};

const FRAMING_HEADERS = Object.freeze([
  "host", "content-length", "transfer-encoding", "connection", "trailer",
  "te", "upgrade", "expect", "keep-alive", "proxy-connection", "content-encoding",
]);

function invalid(message: string): CredentialedRequestValidationError {
  return new CredentialedRequestValidationError({ message });
}

function transportFailure(): CredentialedRequestTransportError {
  // Dependencies can throw arbitrary strings, including the target, secret or signature.
  return new CredentialedRequestTransportError({ message: "Strict credentialed HTTP request failed." });
}

function strictBudgets(deps: StrictCredentialDeps): WireLimits {
  const { upload, encoded, decoded } = deps.limits;
  for (const value of [upload, encoded, decoded, deps.timeoutMs]) {
    // Missing or unbounded budgets cannot constrain an untrusted upload or response.
    if (!Number.isSafeInteger(value) || value <= 0) throw invalid("Strict HTTP budgets must be positive safe integers.");
  }
  return { upload, encoded, decoded };
}

function validatedHeader(headers: Record<string, string>, name: string, value: string): string {
  try {
    validateHeaderName(name);
    validateHeaderValue(name, value);
  } catch {
    // Validation errors can echo input. Report a fixed message before reading a body.
    throw invalid("Invalid strict HTTP caller header.");
  }
  // Refuse case-folding collisions and caller-supplied framing before starting the upload.
  if (name in headers || FRAMING_HEADERS.includes(name) || /[\x00-\x1f\x7f]/.test(value)) {
    throw invalid("Invalid strict HTTP caller header.");
  }
  return value;
}

function strictHeaders(raw: StrictRequestOptions["headers"]): Record<string, string> {
  const headers: Record<string, string> = Object.create(null);
  if (raw === undefined) return headers;
  const candidate = { value: raw };
  if (!isNonArrayRecord(candidate)) throw invalid("Invalid strict HTTP caller headers.");
  for (const [rawName, value] of Object.entries(candidate.value)) {
    const name = rawName.toLowerCase();
    try {
      // Apply the legacy credential policy without exposing invalid names in a public error.
      headers[name] = validatedHeader(headers, name, validateHeaderEntry(rawName, value));
    } catch {
      throw invalid("Invalid strict HTTP caller header.");
    }
  }
  return headers;
}

function strictUrl(raw: unknown): URL {
  const url = parseRequestUrl(raw);
  // The strict transport cannot use an unencrypted target.
  if (url.protocol !== "https:") throw invalid("Strict credentialed HTTP requires HTTPS.");
  url.hash = "";
  return url;
}

function assertOrigin(url: URL, target: CredentialTarget): void {
  // Compare exact origins both before upload consumption and after plaintext resolution.
  if (!allowedOriginsFor(target).includes(url.origin)) throw invalid("Target origin is outside the saved credential scope.");
}

function createDeadline(timeoutMs: number, caller: AbortSignal) {
  const deadline = performance.now() + timeoutMs;
  const expired = new AbortController();
  const signal = AbortSignal.any([caller, expired.signal]);
  let timer: ReturnType<typeof setTimeout>;
  function arm() {
    const remaining = deadline - performance.now();
    // Slice long timers because Node clamps out-of-range delays to one millisecond.
    if (remaining <= 0) {
      expired.abort(transportFailure());
      return;
    }
    timer = setTimeout(arm, Math.min(2_147_483_647, Math.ceil(remaining)));
    timer.unref();
  }
  arm();
  return {
    signal,
    remaining() {
      const remaining = Math.ceil(deadline - performance.now());
      // Check monotonic time even when a fast iterable keeps the timer callback from running.
      if (remaining <= 0) expired.abort(transportFailure());
      if (signal.aborted) throw transportFailure();
      return remaining;
    },
    close() { clearTimeout(timer); },
  };
}

type Deadline = ReturnType<typeof createDeadline>;

async function beforeDeadline<T>(deadline: Deadline, work: () => Promise<T>): Promise<T> {
  deadline.remaining();
  const { signal } = deadline;
  let abort = () => {};
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(transportFailure());
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    const result = await Promise.race([cancelled, Promise.resolve().then(() => {
      deadline.remaining();
      return work();
    })]);
    deadline.remaining();
    return result;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

function assertUploadSize(size: number, cap: number): void {
  // Check limits before allocating a copy of caller-controlled bytes.
  if (size > cap) throw invalid("Strict HTTP upload exceeded the byte limit.");
}

function closeUpload(iterator: AsyncIterator<Uint8Array>): void {
  try {
    // Generators can queue return behind a blocked next. Request closure without extending the deadline.
    void Promise.resolve(iterator.return?.()).catch(() => {});
  } catch {
    // A failing cleanup cannot replace the original validation or cancellation failure.
  }
}

function openUpload(body: AsyncIterable<Uint8Array>): AsyncIterator<Uint8Array> {
  try {
    return body[Symbol.asyncIterator]();
  } catch {
    // A source error can contain upload data or a credential-shaped exception.
    throw transportFailure();
  }
}

async function pullUpload(iterator: AsyncIterator<Uint8Array>): Promise<IteratorResult<Uint8Array>> {
  try {
    return await iterator.next();
  } catch {
    throw transportFailure();
  }
}

async function collectUpload(body: AsyncIterable<Uint8Array>, cap: number, deadline: Deadline): Promise<Uint8Array> {
  const iterator = openUpload(body);
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const next = await beforeDeadline(deadline, () => pullUpload(iterator));
      // A naturally exhausted iterator has already released its source.
      if (next.done) break;
      const chunk = next.value;
      // Runtime callers may yield non-binary chunks despite the declared iterable type.
      if (!(chunk instanceof Uint8Array)) throw invalid("Strict HTTP upload chunks must be byte arrays.");
      length += chunk.byteLength;
      assertUploadSize(length, cap);
      // Producers may reuse one mutable buffer; own each chunk before requesting the next.
      if (chunk.byteLength !== 0) chunks.push(new Uint8Array(chunk));
    }
  } catch (error) {
    closeUpload(iterator);
    throw error;
  }
  return Buffer.concat(chunks, length);
}

async function prepareUpload(body: Upload | undefined, cap: number, deadline: Deadline): Promise<Uint8Array> {
  deadline.remaining();
  if (body === undefined) return new Uint8Array();
  if (typeof body === "string") {
    assertUploadSize(Buffer.byteLength(body, "utf8"), cap);
    return Buffer.from(body, "utf8");
  }
  if (body instanceof Uint8Array) {
    assertUploadSize(body.byteLength, cap);
    return new Uint8Array(body);
  }
  // Untyped inputs cannot opt into implicit object serialization or synchronous iteration.
  if (body === null || typeof body[Symbol.asyncIterator] !== "function") throw invalid("Invalid strict HTTP upload source.");
  return collectUpload(body, cap, deadline);
}

function missingCredential(): CredentialNotFoundError {
  return new CredentialNotFoundError({ message: "No matching credential in this workspace." });
}

type Scope = { workspaceId: string; label: string };

async function describeTarget(deps: StrictCredentialDeps, scope: Scope): Promise<CredentialTarget | null> {
  try {
    return await deps.resolver.describe(scope);
  } catch {
    // Metadata providers may include the storage key or unredacted error details.
    throw transportFailure();
  }
}

async function authorizeStrict(
  deps: StrictCredentialDeps, scope: Scope, credential: ResolvedCredential, message: WireMessage, deadline: Deadline,
): Promise<{ headers: Readonly<Record<string, string>>; redaction: ResponseRedaction }> {
  const schemes = await beforeDeadline(deadline, () => deps.schemeRegistry.load({ workspaceId: scope.workspaceId }));
  const connection = credential.connection;
  const defaultAuth = buildAuthorizationHeader({ connection, schemes });
  const headers = deps.sign === undefined
    ? { authorization: defaultAuth }
    : { ...await beforeDeadline(deadline, () => deps.sign!(credential, message)) };
  // Keep both spellings because the guard trims the value before putting it on the wire.
  const reflectedValues = Object.values(headers).flatMap((value) => [value, value.trim()]);
  const secrets = [...buildResponseSecrets(connection, defaultAuth, schemes), ...reflectedValues];
  // Replace a whole signature first if it also contains the raw token.
  secrets.sort((left, right) => right.length - left.length);
  return { headers, redaction: { connection, schemes, secrets } };
}

function checkReply(reply: WireReply, limits: WireLimits): void {
  // Fail closed if an injected guard returns an invalid status, redirect, or over-budget response.
  const { status, bytes } = reply;
  const redirect = status >= 300 && status < 400;
  if (!Number.isInteger(status) || status < 200 || redirect) {
    throw transportFailure();
  }
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > limits.decoded) throw transportFailure();
}

async function sendPrepared(
  deps: StrictCredentialDeps, scope: Scope, prepared: StrictSend, deadline: Deadline,
): Promise<CredentialedRequestExecutedResult> {
  let redaction: ResponseRedaction | undefined;
  let bindingFailure: CredentialNotFoundError | CredentialedRequestValidationError | undefined;
  let started = false;
  const url = new URL(prepared.url);
  let reply: WireReply;
  try {
    reply = await beforeDeadline(deadline, () => deps.guard.send(prepared, async (message) => {
      deadline.remaining();
      // Only a guard that authorizes this origin once may obtain the scoped credential.
      if (started || new URL(message.url).origin !== url.origin) throw transportFailure();
      started = true;
      const credential = await beforeDeadline(deadline, () => deps.resolver.resolve(scope));
      try {
        if (!credential) throw missingCredential();
        assertOrigin(url, credential);
      } catch (error) {
        if (error instanceof CredentialNotFoundError || error instanceof CredentialedRequestValidationError) bindingFailure = error;
        throw error;
      }
      const signed = await authorizeStrict(deps, scope, credential, message, deadline);
      redaction = signed.redaction;
      return signed.headers;
    }));
  } catch {
    throw bindingFailure ?? transportFailure();
  }
  // A legacy or broken adapter can return without ever invoking the authorization callback.
  if (!redaction) throw bindingFailure ?? transportFailure();
  checkReply(reply, prepared.limits);
  return buildExecutedResult({
    response: { status: reply.status, headers: {}, bodyText: Buffer.from(reply.bytes).toString("utf8") },
    redaction,
  }, {});
}

/** Prepare one bounded upload, then authorize and send it through the strict guard once. */
export async function sendCredentialedOnce(
  deps: StrictCredentialDeps, input: MakeCredentialedRequestInput, options: StrictRequestOptions,
): Promise<CredentialedRequestExecutedResult> {
  const audit = { at: nowIso({ clock: deps.clock }), label: "", host: "", method: "", bodyBytes: 0 };
  let deadline: Deadline | undefined;
  let status = 0;
  try {
    const limits = strictBudgets(deps);
    deadline = createDeadline(deps.timeoutMs, options.signal);
    audit.label = requireLabel(input.label);
    audit.method = validateMethod(input.method);
    const url = strictUrl(input.url);
    audit.host = url.hostname;
    const headers = strictHeaders(options.headers);
    // A supplied body, even one that would encode to zero bytes, is invalid for GET.
    if (audit.method === "GET" && options.body !== undefined) throw invalid("GET does not permit a strict HTTP upload.");
    // Missing strict support must fail before the resolver or upload source is accessed.
    if (typeof deps.guard?.send !== "function") throw transportFailure();
    const scope = { workspaceId: input.workspaceId, label: audit.label };
    const target = await beforeDeadline(deadline, () => describeTarget(deps, scope));
    if (!target) throw missingCredential();
    assertOrigin(url, target);
    const bytes = await prepareUpload(options.body, limits.upload, deadline);
    audit.bodyBytes = bytes.byteLength;
    const result = await sendPrepared(deps, scope, {
      method: audit.method, url: url.href, headers, bytes, limits,
      redirect: "error", signal: deadline.signal, timeoutMs: deadline.remaining(),
    }, deadline);
    status = result.status;
    return result;
  } catch (error) {
    if (error instanceof CredentialedRequestValidationError || error instanceof CredentialNotFoundError) throw error;
    throw transportFailure();
  } finally {
    deadline?.close();
    deps.audit.record({ entry: auditEntry(audit, status) });
  }
}

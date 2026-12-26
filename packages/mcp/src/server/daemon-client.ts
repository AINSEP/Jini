/**
 * @module @jini-ai/mcp/server/daemon-client
 * Bounded-I/O JSON GET/POST against a caller-resolved trusted daemon base URL.
 * A long-lived MCP server must report a failed call and keep serving, so this transport throws
 * redacted errors for handleToolCall to convert rather than using the CLI transport's process.exit.
 * Bounded reads, timeouts and redaction follow CR-004/SEC-RB-009.
 *
 * This is a trusted, typically-loopback daemon URL, not attacker-controlled server metadata or
 * an external MCP OAuth endpoint; public-URL SSRF validation is therefore outside this contract.
 */
import { sanitizeUntrustedText } from '@jini-ai/core/text';
import { readCommandInputRecovery, ToolInputError, type CommandInputRecovery } from '@jini-ai/core';
import { parseJsonOrUndef } from '@jini-ai/core/contracts/storage';
import { formatIncidentCopy, isIncidentId, UNAVAILABLE_ERROR_ID } from '@jini-ai/core/errors/reporter';

/** Request deadline. Generous enough for a slow tool call, short enough that a stalled daemon doesn't hang a stdio server turn forever. */
const DEFAULT_TIMEOUT_MS = 15_000;
/** Cap on a daemon response body. Comfortably larger than any real status/run envelope, small enough to bound worst-case memory from a hostile/broken daemon. */
const DEFAULT_MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

type DaemonConflict = { kind: 'conflict'; message: string; action: string };

/**
 * Thrown for a non-2xx daemon response. `status` lets a tool distinguish an unsupported route (404)
 * from other failures without pattern-matching the public error message.
 */
export class DaemonHttpError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly commandRecovery?: CommandInputRecovery;
  readonly conflict?: DaemonConflict;
  readonly recordIds?: readonly string[];
  constructor({ message, status }: { message: string; status: number }, { code, commandRecovery, conflict, recordIds }: { code?: string | undefined; commandRecovery?: CommandInputRecovery; conflict?: DaemonConflict; recordIds?: readonly string[] } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    if (commandRecovery) this.commandRecovery = commandRecovery;
    if (conflict) this.conflict = conflict;
    if (recordIds) this.recordIds = recordIds;
    this.name = 'DaemonHttpError';
  }
}

/** Thrown internally when a response exceeds its byte cap; always translated to a plain `Error` before it crosses this module's public functions. */
export class DaemonResponseTooLargeError extends Error {
  readonly limitBytes: number;
  constructor({ limitBytes }: { limitBytes: number }) {
    super(`daemon response exceeded the ${limitBytes}-byte limit`);
    this.limitBytes = limitBytes;
    this.name = 'DaemonResponseTooLargeError';
  }
}

/** A local deadline does not tell us whether a remote write started. */
export class DaemonRequestTimeout extends Error {}

export interface DaemonRequestOptions {
  /** Exact host-registered IDs that may appear in diagnostics; credentials are always redacted. */
  diagnosticToolIds?: readonly string[];
  /** Defaults to the global `fetch`; inject for tests. */
  fetchImpl?: typeof fetch;
  headers?: Record<string, string>;
  /** Request deadline in ms. Null delegates lifetime to caller/run cancellation; omission uses DEFAULT_TIMEOUT_MS. */
  timeoutMs?: number | null;
  /** Maximum daemon response size in bytes before the read is aborted. Defaults to {@link DEFAULT_MAX_RESPONSE_BYTES}. */
  maxResponseBytes?: number;
  /** Caller-supplied cancellation signal; combined with the internal timeout signal, so either one aborts the request. */
  signal?: AbortSignal;
}

interface DaemonErrorEnvelope {
  error?: { code?: unknown; message?: unknown; requestId?: unknown; details?: unknown };
}

/** Rejects up front when a declared `content-length` already exceeds the cap; a missing or non-numeric header defers to the byte-counted read. */
function assertDeclaredLengthWithinLimit(resp: Response, maxBytes: number): void {
  // `headers?.get?.` tolerates response-like doubles; a missing header becomes NaN (Number(null) would be 0).
  const declared = Number(resp.headers?.get?.('content-length') ?? Number.NaN);
  if (Number.isFinite(declared) && declared > maxBytes) throw new DaemonResponseTooLargeError({ limitBytes: maxBytes });
}

/** Decodes a body stream chunk by chunk, rejecting as soon as the running byte total passes `maxBytes`. Always releases the reader lock. */
async function readStreamWithLimit(reader: ReadableStreamDefaultReader<Uint8Array>, maxBytes: number): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  let total = 0;
  try {
    for (let step = await reader.read(); !step.done; step = await reader.read()) {
      // A reader double may yield a step without bytes; count it as empty.
      const chunk = step.value ?? new Uint8Array();
      total += chunk.byteLength;
      if (total > maxBytes) throw new DaemonResponseTooLargeError({ limitBytes: maxBytes });
      text += decoder.decode(chunk, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

/** `resp.text()` fallback for response-like doubles with no reader, byte-checked (UTF-8) before it is parsed. */
async function readTextWithLimit(resp: Response, maxBytes: number): Promise<string> {
  const text = await resp.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new DaemonResponseTooLargeError({ limitBytes: maxBytes });
  return text;
}

/**
 * Read `resp`'s body as JSON without ever buffering past `maxBytes`. Prefers streaming via
 * `resp.body`'s reader (what a real `fetch()` `Response` provides), rejecting mid-stream once the
 * cap is exceeded rather than buffering a huge response whole first; falls back to `resp.text()`
 * (still byte-checked before parsing) for response-like test doubles that expose no reader. A body
 * that isn't valid JSON resolves to `{}` rather than throwing — a malformed daemon response should
 * surface as a normal non-2xx/shape mismatch to the caller, not an opaque parse exception.
 */
async function readJsonWithLimit({ resp, maxBytes }: { resp: Response; maxBytes: number }, _options = {}): Promise<unknown> {
  assertDeclaredLengthWithinLimit(resp, maxBytes);
  const body = resp.body;
  const text = body != null && typeof body.getReader === 'function'
    ? await readStreamWithLimit(body.getReader(), maxBytes)
    : await readTextWithLimit(resp, maxBytes);
  const parsed: unknown = parseJsonOrUndef({ s: text });
  // JSON null is data; only an absent or malformed document falls back to an empty object.
  return parsed === undefined ? {} : parsed;
}

/** Formats a `fetch()` rejection (network-unreachable) into a message safe to surface as an MCP tool error. */
function formatConnectionFailure(err: unknown, baseUrl: string, options: DaemonRequestOptions): string {
  const cause = err !== null && typeof err === 'object' ? (err as { cause?: unknown }).cause : null;
  const code =
    cause !== null && typeof cause === 'object' && typeof (cause as { code?: unknown }).code === 'string'
      ? (cause as { code: string }).code
      : null;
  if (code === 'ECONNREFUSED' || code === 'ENOTFOUND') {
    return safeDiagnostic({ text: `cannot reach the daemon at ${baseUrl}. Is it running?` }, options);
  }
  const message = err instanceof Error ? err.message : String(err);
  return safeDiagnostic({ text: message }, options);
}

const CREDENTIAL_HEADER_RE = /^(?:(?:proxy-)?authorization|x-api-key)$/i;

/** Remove URL credentials, queries and fragments before ordinary secret/control redaction.
 * Even short query tokens are secrets; token-length heuristics cannot protect them.
 * Opaque runs stay masked except identifier-shaped slugs/tool IDs; configured header values
 * also use exact-secret masking at eight characters or more;
 * short header values would otherwise erase ordinary words from recovery hints.
 * Credential headers (the run credential) are masked at any length: a short secret leaking
 * outweighs a hint losing a few characters. Core never substitutes them inside a credential
 * label or marker, so they cannot split another credential's label.
 * @complexity Local scans of diagnostic text and header values, plus core's exact-secret replacements.
 */
export function safeDiagnostic({ text }: { text: string }, options: DaemonRequestOptions = {}): string {
  const redacted = text.replace(/https?:\/\/[^\s<>"']+/gi, url => {
    try {
      const parsed = new URL(url);
      if (!parsed.username && !parsed.password && !parsed.search && !parsed.hash) return url;
      parsed.username = '';
      parsed.password = '';
      parsed.search = '';
      parsed.hash = '';
      return parsed.toString();
    } catch {
      return '[redacted URL]';
    }
  });
  return sanitizeUntrustedText({ text: redacted }, {
    keepIdentifiers: true,
    exactSecrets: diagnosticHeaderSecrets(options),
    ...(options.diagnosticToolIds === undefined ? {} : { diagnosticToolIds: options.diagnosticToolIds }),
  });
}

function diagnosticHeaderSecrets(options: DaemonRequestOptions): string[] {
  return Object.entries(options.headers ?? {}).flatMap(([name, value]) => [value, value.replace(/^(?:Bearer|Basic)\s+/i, '')]
    .filter(secret => CREDENTIAL_HEADER_RE.test(name) || secret.length >= 8));
}

/** Formats a non-2xx daemon response into a message safe to surface as an MCP tool error. */
function formatDaemonHttpError({ status, data }: { status: number; data: unknown }, options: DaemonRequestOptions): string {
  const envelope = data as DaemonErrorEnvelope;
  const code = typeof envelope?.error?.code === 'string' ? envelope.error.code : undefined;
  const rawMessage = typeof envelope?.error?.message === 'string' ? envelope.error.message : undefined;
  const message = refusalMessage({ status, message: rawMessage, requestId: envelope?.error?.requestId });
  const detail = [code, message].filter(value => value !== undefined).join(': ');
  return safeDiagnostic({ text: detail ? `HTTP ${status}: ${detail}` : `HTTP ${status}` }, options);
}

function refusalMessage({ status, message, requestId }: {
  status: number; message: string | undefined; requestId: unknown;
}): string | undefined {
  if (status < 400 || status >= 500 || !message) return message;
  if (!isIncidentId(requestId) || requestId === UNAVAILABLE_ERROR_ID) return message;
  return message.includes(requestId) ? message : formatIncidentCopy({ message, reference: requestId });
}

/** Constructed only while decoding a typed response from the configured authenticated daemon. */
class RecordedDaemonHttpError extends DaemonHttpError {
  readonly incidentId: string;

  constructor(required: { status: number; message: string }, { incidentId, code }: { incidentId: string; code: string }) {
    super(required, { code });
    this.incidentId = incidentId;
  }
}

export function readDaemonIncident({ error }: { error: unknown }): string | undefined {
  return error instanceof RecordedDaemonHttpError ? error.incidentId : undefined;
}

type DaemonRefusalCopy = { code: string; message: string };

/** Keep the caller's copy available alongside the HTTP diagnostic used by transport callers. */
class DaemonRefusalHttpError extends DaemonHttpError {
  constructor(required: { status: number; message: string }, options: ConstructorParameters<typeof DaemonHttpError>[1],
    readonly refusal: DaemonRefusalCopy) {
    super(required, options);
  }
}

export function readDaemonRefusalCopy({ error }: { error: DaemonHttpError }): DaemonRefusalCopy | undefined {
  return error instanceof DaemonRefusalHttpError ? error.refusal : undefined;
}

function daemonHttpError({ resp, data }: { resp: Response; data: unknown }, options: DaemonRequestOptions): DaemonHttpError {
  const envelope = (data as DaemonErrorEnvelope | null)?.error;
  const code = typeof envelope?.code === 'string' ? envelope.code : undefined;
  const required = { message: formatDaemonHttpError({ status: resp.status, data }, options), status: resp.status };
  const receipt = readDaemonErrorReceipt({ status: resp.status, code, incidentId: envelope?.requestId });
  if (receipt !== undefined && daemonResponseAuthenticated({ resp, options })) {
    return new RecordedDaemonHttpError(required, receipt);
  }
  const details = { code, ...daemonRefusalDetails({ resp, code, details: envelope?.details }, options) };
  const refusal = daemonRefusalCopy({ status: resp.status, code, message: envelope?.message, requestId: envelope?.requestId }, options);
  return refusal === undefined ? new DaemonHttpError(required, details) : new DaemonRefusalHttpError(required, details, refusal);
}

function daemonRefusalCopy({ status, code, message, requestId }: { status: number; code: string | undefined; message: unknown; requestId: unknown },
  options: DaemonRequestOptions): DaemonRefusalCopy | undefined {
  if (status < 400 || status >= 500 || !code || typeof message !== 'string') return undefined;
  const text = refusalMessage({ status, message, requestId }) ?? message;
  return { code: safeDiagnostic({ text: code }, options), message: safeDiagnostic({ text }, options) };
}

function daemonRefusalDetails(
  input: { resp: Response; code: string | undefined; details: unknown }, options: DaemonRequestOptions,
) {
  const commandRecovery = daemonCommandRecovery(input);
  const conflict = readDaemonConflict(input, options);
  const recordIds = daemonRecordIds(input, options);
  return { ...(commandRecovery ? { commandRecovery } : {}), ...(conflict ? { conflict } : {}), ...(recordIds ? { recordIds } : {}) };
}

function daemonRecordIds({ resp, code, details }: { resp: Response; code: string | undefined; details: unknown }, options: DaemonRequestOptions) {
  const refusal = (resp.status === 400 && code === 'BAD_REQUEST') || (resp.status === 409 && code === 'CONFLICT');
  if (!refusal || !daemonResponseAuthenticated({ resp, options })) return undefined;
  if (!details || typeof details !== 'object' || !('recordIds' in details)) return undefined;
  return ToolInputError.validateRecordIds(details.recordIds, { exactSecrets: diagnosticHeaderSecrets(options) });
}

function readDaemonConflict(
  { resp, code, details }: { resp: Response; code: string | undefined; details: unknown }, options: DaemonRequestOptions,
): DaemonConflict | undefined {
  if (resp.status !== 409 || resp.redirected || code !== 'CONFLICT' || typeof details !== 'object' || details === null) return undefined;
  const { kind, message, action } = details as Partial<DaemonConflict>;
  if (kind !== 'conflict' || typeof message !== 'string' || typeof action !== 'string') return undefined;
  return { kind, message: safeDiagnostic({ text: message }, options), action: safeDiagnostic({ text: action }, options) };
}

function daemonCommandRecovery({ resp, code, details }: { resp: Response; code: string | undefined; details: unknown }) {
  if (resp.status !== 400 || code !== 'BAD_REQUEST' || resp.redirected) return undefined;
  const recovery = readCommandInputRecovery({ value: details });
  if (recovery === undefined) return undefined;
  // The recovery reader preserves extra properties. Identifiers only enter through the
  // authenticated and redacted field above, including when both kinds of details are present.
  const { recordIds: _recordIds, ...publicRecovery } = recovery as CommandInputRecovery & { recordIds?: unknown };
  return publicRecovery;
}

function matchesIncidentStatus({ status, code }: { status: number; code: string }): boolean {
  return (status === 500 && code === 'INTERNAL_ERROR') || (status === 422 && code === 'TOOL_EXECUTION_FAILED')
    || (status === 408 && code === 'TOOL_APPROVAL_TIMEOUT');
}

function readDaemonErrorReceipt(
  { status, code, incidentId }: { status: number; code: string | undefined; incidentId: unknown },
): { incidentId: string; code: string } | undefined {
  if (code === undefined || !matchesIncidentStatus({ status, code }) || typeof incidentId !== 'string') return undefined;
  if (incidentId === UNAVAILABLE_ERROR_ID || !/^ERR-[0-9A-F]{4}(?:-[0-9A-F]{4}){3}$/.test(incidentId)) return undefined;
  return { incidentId, code };
}

function daemonResponseAuthenticated({ resp, options }: { resp: Response; options: DaemonRequestOptions }): boolean {
  return !resp.redirected && Object.entries(options.headers ?? {}).some(([name, value]) => CREDENTIAL_HEADER_RE.test(name) && value.length > 0);
}

interface DaemonRequestInit {
  readonly method: 'GET' | 'POST';
  readonly body?: unknown;
}

/**
 * Arms the request deadline and combines it with the caller's signal, so either one aborts the
 * request. `clear` must run once the request settles.
 */
function startDeadline({ route, timeoutMs }: { route: string; timeoutMs: number | null }, { signal }: { signal?: AbortSignal | undefined }): { signal: AbortSignal; clear: () => void } {
  const timeoutController = new AbortController();
  // An interactive delegated call is bounded by its run/caller cancellation, not human reading time.
  if (timeoutMs === null) return { signal: signal ?? timeoutController.signal, clear: () => {} };
  const timeoutHandle = setTimeout(() => {
    timeoutController.abort(new DaemonRequestTimeout(`request to ${route} timed out after ${timeoutMs}ms`));
  }, timeoutMs);
  // A stdio server turn shouldn't be kept alive purely by this timer.
  (timeoutHandle as unknown as { unref?: () => void }).unref?.();
  return {
    signal: signal !== undefined ? AbortSignal.any([signal, timeoutController.signal]) : timeoutController.signal,
    clear: () => clearTimeout(timeoutHandle),
  };
}

/** Builds the `fetch` init: POST carries a JSON body (default `{}`) and a content-type the caller's headers may override; GET carries neither. */
function buildFetchInit(init: DaemonRequestInit, { headers, signal }: { headers: Record<string, string> | undefined; signal: AbortSignal }): RequestInit {
  if (init.method === 'GET') return { method: 'GET', headers: { ...headers }, signal };
  return { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(init.body ?? {}), signal };
}

/** Reads the body under the byte cap, converting a cap overrun into a redacted `Error`; any other read failure propagates unchanged. */
async function readBodyOrExplain({ resp, url, maxResponseBytes }: { resp: Response; url: string; maxResponseBytes: number }, options: DaemonRequestOptions): Promise<unknown> {
  try {
    return await readJsonWithLimit({ resp, maxBytes: maxResponseBytes });
  } catch (err) {
    if (err instanceof DaemonResponseTooLargeError) {
      throw new Error(safeDiagnostic({ text: `response from ${url} exceeded the ${err.limitBytes}-byte limit` }, options));
    }
    throw err;
  }
}

/**
 * Shared transport core behind {@link getDaemonJson} and {@link postDaemonJson}: fetch
 * `<baseUrl><route>` with a bounded timeout and response-size cap, and turn a network failure or a
 * non-2xx daemon response into a thrown, already-redacted `Error` — this function either resolves
 * with the parsed body or throws. Never calls `process.exit`.
 */
async function requestDaemonJson(
  baseUrl: string,
  route: string,
  init: DaemonRequestInit,
  options: DaemonRequestOptions = {},
): Promise<unknown> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = `${baseUrl}${route}`;
  const deadline = startDeadline({ route, timeoutMs: options.timeoutMs === undefined ? DEFAULT_TIMEOUT_MS : options.timeoutMs }, { signal: options.signal });

  try {
    let resp: Response;
    try {
      resp = await fetchImpl(url, buildFetchInit(init, { headers: options.headers, signal: deadline.signal }));
    } catch (err) {
      if (deadline.signal.reason instanceof DaemonRequestTimeout) {
        throw new DaemonRequestTimeout(formatConnectionFailure(deadline.signal.reason, baseUrl, options));
      }
      throw new Error(formatConnectionFailure(err, baseUrl, options));
    }

    const data = await readBodyOrExplain({ resp, url, maxResponseBytes: options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES }, options);
    if (!resp.ok) {
      throw daemonHttpError({ resp, data }, options);
    }
    return data;
  } finally {
    deadline.clear();
  }
}

/** `GET <baseUrl><route>` and return the parsed JSON response, throwing on network failure or a non-2xx status. */
export async function getDaemonJson<T = unknown>({ baseUrl, route }: { baseUrl: string; route: string }, options?: DaemonRequestOptions): Promise<T> {
  return requestDaemonJson(baseUrl, route, { method: 'GET' }, options) as Promise<T>;
}

/** `POST body` (JSON-serialized) to `<baseUrl><route>` and return the parsed JSON response, throwing on network failure or a non-2xx status. */
export async function postDaemonJson<T = unknown>({ baseUrl, route, body }: { baseUrl: string; route: string; body: unknown }, options?: DaemonRequestOptions): Promise<T> {
  return requestDaemonJson(baseUrl, route, { method: 'POST', body }, options) as Promise<T>;
}

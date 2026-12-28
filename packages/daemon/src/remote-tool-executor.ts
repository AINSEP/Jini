import { settledPermissionRefusal } from './tool-permission-refusal.js';
import { ClientFacingError, statusForError } from '@jini-ai/core/contracts/server';
import { UNAVAILABLE_ERROR_ID } from '@jini-ai/core/errors/reporter';
import { isToolIncidentId, ReportedToolError, stampToolIncident, toolIncidentMessage } from './core/tool-incident.js';
/**
 * @module remote-tool-executor
 *
 * A `ToolExecutor` whose calls run in ANOTHER process on the same machine: the client end of
 * `@jini-ai/daemon/http`'s `registerToolExecutionRoutes`. A host whose agent runtime lives in one
 * process and whose gated tool surface lives in another (a slim daemon beside a site server) wires
 * this in where an in-process executor would go; the far side's own executor still authorizes,
 * confirms, audits and runs the call, so nothing is gated twice here and nothing is gated less.
 *
 * Wire protocol (one POST per call, `application/x-ndjson` response):
 * - request body `{ executionId, principal, run: { id }, toolId, input, context? }`, where `context`
 *   is opaque host JSON from `contextFor`;
 *   host-bound calls additionally carry the caller's `operationId`, not a second execution id;
 * - a 200 status line is flushed BEFORE the far executor is called, then zero or more
 *   `{"type":"surface","emission":…}` lines, then exactly one `{"type":"result","result":…}` or
 *   `{"type":"throw","error":{"name","message","code?"}}` line;
 * - every refusal (400/401/403/413/503) is a non-200 status sent before the far executor runs.
 *
 * At-most-once. This client never retries. A failure is thrown as a {@link ToolRpcError} with one of
 * two codes, and a caller decides what to tell the model from the code alone:
 * - `TOOL_NOT_DISPATCHED`: the socket never connected, or the far side answered with a non-200
 *   status. Nothing ran, so the caller may retry.
 * - `TOOL_OUTCOME_UNKNOWN`: anything else after the request was written — a reset, a hang-up, an end
 *   with no terminal line, a malformed line (including a terminal line missing a field a settled call
 *   must carry). "No headers seen yet" is NOT proof that nothing ran: a TCP reset can discard bytes
 *   the far side already sent, so the call may have committed.
 *
 * Transport is `node:http.request` (`node:https.request` for an `https:` base URL, which honours the
 * process trust store including `NODE_EXTRA_CA_CERTS`) with a fresh connection per call
 * (`agent: false`), never `fetch` and never a pooled keep-alive socket: a reused socket the far side
 * already closed fails with a reset after the write, which would turn a call that never ran into an
 * "outcome unknown" one. There is no idle timeout because a tool may legitimately park on a human for
 * a long time.
 */
import { isNonArrayRecord } from '@jini-ai/core/records';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { describeErrorForLog } from '@jini-ai/core/model-facing-tool-errors';
import { randomUUID } from 'node:crypto';
import * as http from 'node:http';
import * as https from 'node:https';
import { TLSSocket } from 'node:tls';
import { ToolInputError, type AssistantApprovalCopy, type Principal, type RunRef, type SurfaceEmission, type SurfaceEmitter } from '@jini-ai/core';
import type { ToolExecutionResult, ToolExecutionStatus, ToolExecutor } from "./tool-executor-types.js";

export type ToolRpcErrorCode = 'TOOL_NOT_DISPATCHED' | 'TOOL_OUTCOME_UNKNOWN';

/** A remote tool call that failed in transport. `code` says whether the call may have run; see the module doc. */
export class ToolRpcError extends Error {
  readonly code: ToolRpcErrorCode;

  constructor({ code, message }: { readonly code: ToolRpcErrorCode; readonly message: string }, optional: ErrorOptions = {}) {
    super(message, optional);
    this.name = 'ToolRpcError';
    this.code = code;
  }
}

/** The POST body `registerToolExecutionRoutes` accepts. */
export interface ToolExecutionWireRequest {
  readonly assistantApproval?: AssistantApprovalCopy | undefined;
  readonly executionId: string;
  readonly operationId?: string;
  readonly validateCommandInput?: true;
  readonly principal: Principal;
  readonly run: RunRef;
  readonly toolId: string;
  readonly input: unknown;
  /** Opaque host JSON, handed to the far side's `runWithContext`. */
  readonly context?: unknown;
}

/** What a far-side throw carries over the wire. */
export interface ToolExecutionWireError {
  readonly name: string;
  readonly message: string;
  readonly code?: string;
  readonly errorId?: string;
  readonly recordIds?: readonly string[];
}

/** One NDJSON line of a tool-execution response. */
export type ToolExecutionWireLine =
  | { readonly type: 'surface'; readonly emission: SurfaceEmission }
  | { readonly type: 'result'; readonly result: ToolExecutionResult }
  | { readonly type: 'throw'; readonly error: ToolExecutionWireError };

type TerminalWireLine = Exclude<ToolExecutionWireLine, { readonly type: 'surface' }>;

export const TOOL_EXECUTIONS_ROUTE_PATH = '/internal/tool-executions';

export interface RemoteToolExecutorRequired {
  /** Origin of the far server, e.g. `http://127.0.0.1:3000`. */
  readonly baseUrl: string;
  /** Bearer secret the far route checks. */
  readonly token: string;
}

export interface RemoteToolExecutorOptional {
  /**
   * Injectable request function for the base URL's scheme. Omitted → `node:https.request` for
   * `https:`, else `node:http.request`. A host whose local CA is not in the process trust store wraps
   * `https.request` with its `ca`; tests use it to observe or fail the transport.
   */
  readonly request?: typeof http.request;
  /** Builds the opaque per-call `context` the far side receives. Omitted → no `context` field. */
  readonly contextFor?: (required: { readonly principal: Principal; readonly run: RunRef; readonly toolId: string }, optional?: Record<string, never>) => unknown;
}

interface CallSettlers {
  readonly resolve: (result: ToolExecutionResult) => void;
  readonly reject: (error: Error) => void;
}

const TOOL_EXECUTION_STATUSES: ReadonlySet<unknown> = new Set<ToolExecutionStatus>(['completed', 'denied', 'confirmation-denied', 'timed-out', 'cancelled', 'failed']);

/**
 * The shape each line type must carry. A terminal line settles the call, so it must hold every field
 * a settled call needs: `{"type":"result","result":{}}` accepted as-is would record an ordinary
 * result and let a continuation repeat a call that may have committed.
 */
const LINE_SHAPES: ReadonlyMap<unknown, (line: Record<string, unknown>) => boolean> = new Map([
  ['surface', (line) => isNonArrayRecord({ value: line.emission })],
  ['result', (line) => {
    const result = { value: line.result };
    return isNonArrayRecord(result) && typeof result.value.executionId === 'string' && TOOL_EXECUTION_STATUSES.has(result.value.status);
  }],
  ['throw', (line) => {
    const error = { value: line.error };
    return isNonArrayRecord(error) && typeof error.value.message === 'string';
  }],
]);

/** Parses one NDJSON line; `null` means malformed, which the caller treats as outcome unknown. */
export function parseToolExecutionLine(
  { text }: { readonly text: string },
  { authenticatedPeer }: { readonly authenticatedPeer?: true } = {},
): ToolExecutionWireLine | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const candidate = { value };
  const valid = isNonArrayRecord(candidate) && LINE_SHAPES.get(candidate.value.type)?.(candidate.value) === true;
  if (!valid) return null;
  const line = value as ToolExecutionWireLine;
  if (!authenticatedPeer) return withoutRecordIds(line);
  if (line.type !== 'result') return line;
  return { ...line, result: readPeerResult({ result: line.result }) };
}

/** Only an authenticated peer may name records, so the ids of any other never leave the parser. */
function withoutRecordIds(line: ToolExecutionWireLine): ToolExecutionWireLine {
  if (line.type === 'result') {
    const { recordIds: _dropped, ...result } = line.result;
    return { ...line, result };
  }
  if (line.type !== 'throw') return line;
  const { recordIds: _dropped, ...error } = line.error;
  return { ...line, error };
}

/**
 * Turns a far-side throw back into an error a local caller can branch on. `ToolInputError` keeps its
 * class, because the in-process executor throws it for an unknown tool id and callers test it with
 * `instanceof`. For an authenticated peer, a typed incident frame also preserves ownership.
 */
export function rehydrateToolExecutionError(
  { error }: { readonly error: ToolExecutionWireError },
  { authenticatedPeer }: { readonly authenticatedPeer?: true } = {},
): Error {
  const known = rehydrateKnownToolError({ error, trusted: authenticatedPeer === true });
  if (known) return known;
  if (error.code === 'INTERNAL_ERROR' && error.name === 'ToolExecutionFailure') {
    return rehydrateToolIncident({ errorId: error.errorId }, { authenticatedPeer: authenticatedPeer === true });
  }
  const rebuilt = new Error(error.message) as Error & { code?: string };
  rebuilt.name = typeof error.name === 'string' ? error.name : 'Error';
  if (typeof error.code === 'string') rebuilt.code = error.code;
  return rebuilt;
}

function rehydrateToolIncident(
  { errorId }: { errorId: string | undefined }, { authenticatedPeer }: { authenticatedPeer: boolean },
): Error {
  const recordedId = typeof errorId === 'string' && isToolIncidentId({ value: errorId }) ? errorId : undefined;
  if (authenticatedPeer && recordedId !== undefined) return new ReportedToolError({ errorId: recordedId });
  // A peer can settle the call even if its reporter was unavailable. Leave ownership with the next boundary.
  const message = toolIncidentMessage({ errorId: recordedId ?? UNAVAILABLE_ERROR_ID });
  return Object.assign(new Error(message), { name: 'ToolExecutionFailure', code: 'INTERNAL_ERROR' });
}

function rehydrateKnownToolError({ error, trusted }: { error: ToolExecutionWireError; trusted: boolean }): Error | undefined {
  if (error.name === 'ToolInputError') return new ToolInputError({
    message: error.message, ...(trusted && error.recordIds ? { recordIds: error.recordIds } : {}),
  });
  if (error.name === 'ClientFacingError' && typeof error.code === 'string') {
    const apiError = { code: error.code, message: error.message };
    if (statusForError({ error: apiError }) < 500) return new ClientFacingError({ apiError });
  }
  if (error.name === 'ToolRpcError' && (error.code === 'TOOL_NOT_DISPATCHED' || error.code === 'TOOL_OUTCOME_UNKNOWN')) {
    return new ToolRpcError({ code: error.code, message: error.message });
  }
  return undefined;
}

function rpcError(code: ToolRpcErrorCode, detail: string, cause?: unknown): ToolRpcError {
  const prefix = code === 'TOOL_NOT_DISPATCHED' ? 'remote tool call was not dispatched' : 'remote tool call outcome is unknown';
  return new ToolRpcError({ code, message: `${prefix}: ${detail}` }, cause === undefined ? {} : { cause });
}

/**
 * Marks `connected` once the request's socket can carry the request (or immediately for an open one).
 * For TLS that is the finished handshake, not the TCP connect: a refused certificate fails before a
 * byte of the request is written, so nothing ran.
 */
function trackConnect(req: http.ClientRequest, onConnect: () => void): void {
  req.once('socket', (socket) => {
    if (socket.connecting) socket.once(socket instanceof TLSSocket ? 'secureConnect' : 'connect', onConnect);
    else onConnect();
  });
}

/** Opens the POST, or returns `TOOL_NOT_DISPATCHED` when the adapter refuses synchronously (e.g. `ERR_INVALID_PROTOCOL`): nothing was written. */
function openRequest(
  { url, token, body, request }: { readonly url: URL; readonly token: string; readonly body: string; readonly request: typeof http.request },
  _optional: Record<string, never> = {},
): http.ClientRequest | ToolRpcError {
  try {
    return request(url, {
      method: 'POST',
      agent: false,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    });
  } catch (error) {
    return rpcError('TOOL_NOT_DISPATCHED', error instanceof Error ? error.message : String(error), error);
  }
}

/**
 * Reads the NDJSON stream. Surfaces are forwarded strictly in order and the terminal line settles
 * only after every earlier surface was delivered. A surface the local emitter rejects is logged and dropped: the
 * far handler cannot observe that rejection, and failing the call over a display-only message
 * would turn a committed call into an unknown one.
 */
function readToolStream(
  { res, settle, fail }: { readonly res: http.IncomingMessage; readonly settle: (line: TerminalWireLine) => void; readonly fail: (detail: string) => void },
  { emitSurface }: { readonly emitSurface?: SurfaceEmitter | undefined },
): void {
  let buffer = '';
  let terminal = false;
  let surfaces: Promise<void> = Promise.resolve();
  const onLine = (text: string): void => {
    if (terminal || text.trim() === '') return;
    const line = parseToolExecutionLine({ text }, { authenticatedPeer: true });
    if (line === null) { terminal = true; fail('malformed response line'); return; }
    if (line.type === 'surface') {
      surfaces = surfaces.then(() => emitSurface?.(line.emission)).catch((error: unknown) => {
        // Still dropped, but never silently: the far handler may be waiting on this card.
        createConsoleLogger({ prefix: '' }).warn({ message: `[@jini-ai/daemon] could not deliver a remote tool surface: ${describeErrorForLog({ err: error })}` });
      });
      return;
    }
    terminal = true;
    void surfaces.then(() => settle(line));
  };
  res.setEncoding('utf8');
  res.on('data', (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    // String.split always produces at least one member, including for an empty chunk.
    buffer = lines.pop()!;
    lines.forEach(onLine);
  });
  // Once the terminal line is in hand the outcome is known, so a later reset cannot unsettle it.
  const failUnlessTerminal = (detail: string): void => { if (!terminal) fail(detail); };
  res.on('end', () => { onLine(buffer); failUnlessTerminal('response ended without a terminal line'); });
  res.on('aborted', () => failUnlessTerminal('response aborted'));
  res.on('error', (error) => failUnlessTerminal(`response error: ${error.message}`));
}

function settleTerminal(line: TerminalWireLine, settlers: CallSettlers): void {
  if (line.type === 'result') settlers.resolve(line.result);
  else settlers.reject(rehydrateToolExecutionError({ error: line.error }, { authenticatedPeer: true }));
}

/** Only callers that authenticated the peer may promote an ID from a typed terminal result. */
function readPeerResult({ result }: { result: ToolExecutionResult }): ToolExecutionResult {
  const { errorId, status, errorKind } = result;
  if (status === 'failed') {
    if (errorKind === 'validation') return readPeerValidation(result);
    // Permission refusals never carry incident references, even if a peer provides one.
    if (errorKind === 'forbidden') return settledPermissionRefusal(result);
    if (errorKind === 'internal') return readPeerInternalFailure(result);
  }
  if (typeof errorId !== 'string' || !isToolIncidentId({ value: errorId })) return result;
  return status === 'timed-out' || status === 'cancelled' ? stampToolIncident({ result, errorId }) : result;
}

function readPeerInternalFailure(result: ToolExecutionResult): ToolExecutionResult {
  const { errorId } = result;
  // Older peers included the fallback reference in the message as well as the wire field.
  if (errorId === UNAVAILABLE_ERROR_ID) return { ...result, error: toolIncidentMessage({ errorId }) };
  if (typeof errorId !== 'string' || !isToolIncidentId({ value: errorId })) return result;
  return stampToolIncident({ result: { ...result, error: toolIncidentMessage({ errorId }) }, errorId });
}

function readPeerValidation({ recordIds: raw, ...rest }: ToolExecutionResult): ToolExecutionResult {
  const recordIds = ToolInputError.validateRecordIds(raw);
  return recordIds ? { ...rest, recordIds } : rest;
}

/** Starts one POST that settles through `settlers`; returns a cancel that destroys it and resolves `cancelled`. */
function startCall(
  { url, token, body, executionId, settlers }: { readonly url: URL; readonly token: string; readonly body: string; readonly executionId: string; readonly settlers: CallSettlers },
  { request, emitSurface }: { readonly request: typeof http.request; readonly emitSurface?: SurfaceEmitter | undefined },
): () => void {
  const req = openRequest({ url, token, body, request });
  if (req instanceof ToolRpcError) {
    settlers.reject(req);
    return () => undefined;
  }
  let settled = false;
  let connected = false;
  const finish = (outcome: () => void, destroy: boolean): void => {
    if (settled) return;
    settled = true;
    if (destroy) req.destroy();
    outcome();
  };
  const unknown = (detail: string, cause?: unknown): void => finish(() => settlers.reject(rpcError('TOOL_OUTCOME_UNKNOWN', detail, cause)), true);
  trackConnect(req, () => { connected = true; });
  req.on('error', (error) => {
    if (!connected) finish(() => settlers.reject(rpcError('TOOL_NOT_DISPATCHED', error.message, error)), true);
    else unknown(error.message, error);
  });
  req.on('response', (res) => {
    if (res.statusCode !== 200) {
      res.resume();
      finish(() => settlers.reject(rpcError('TOOL_NOT_DISPATCHED', `HTTP ${res.statusCode ?? 'unknown'}`)), true);
      return;
    }
    readToolStream({
      res,
      settle: (line) => finish(() => settleTerminal(line, settlers), false),
      fail: (detail) => unknown(detail),
    }, { emitSurface });
  });
  req.end(body);
  return () => finish(() => settlers.resolve({ executionId, status: 'cancelled' }), true);
}

function wireBody({ executionId, principal, run, toolId, input, operationId, context, validateCommandInput, assistantApproval }: ToolExecutionWireRequest): string {
  return JSON.stringify({ executionId, principal, run: { id: run.id, ...(run.unattended && { unattended: true }) }, toolId, input, operationId, validateCommandInput, assistantApproval, ...(context === undefined ? {} : { context }) });
}

/**
 * Creates the client `ToolExecutor` for a far `registerToolExecutionRoutes` endpoint.
 *
 * - `execute` streams one call; a caller `signal` (or `cancel` with the id sent on the wire) destroys
 *   the request, which the far route turns into its own abort, and settles locally as `cancelled`
 *   — the same result an in-process executor gives a cancelled call.
 * - `getAuditRecord` returns `null`: the far side owns the audit trail.
 * - `resumeConfirmation` throws: confirmations park on, and are answered on, the far side.
 *
 * @complexity O(response bytes) per call; `cancel` is an O(1) map lookup.
 */
export function createRemoteToolExecutor(
  { baseUrl, token }: RemoteToolExecutorRequired,
  { request: injectedRequest, contextFor }: RemoteToolExecutorOptional = {},
): ToolExecutor {
  const url = new URL(TOOL_EXECUTIONS_ROUTE_PATH, baseUrl);
  const request = injectedRequest ?? (url.protocol === 'https:' ? https.request : http.request);
  const inFlight = new Map<string, () => void>();

  async function execute(
    { principal, run, toolId, input, operationId, assistantApproval }: Parameters<ToolExecutor['execute']>[0],
    { signal, emitSurface, validateCommandInput }: NonNullable<Parameters<ToolExecutor['execute']>[1]> = {},
  ): Promise<ToolExecutionResult> {
    const executionId = randomUUID();
    if (signal?.aborted) return { executionId, status: 'cancelled' };
    const body = wireBody({ executionId, principal, run, toolId, input, assistantApproval, ...(operationId === undefined ? {} : { operationId }), ...(validateCommandInput ? { validateCommandInput } : {}), context: contextFor?.({ principal, run, toolId }) });
    let settlers!: CallSettlers;
    const promise = new Promise<ToolExecutionResult>((resolve, reject) => { settlers = { resolve, reject }; });
    const cancel = startCall({ url, token, body, executionId, settlers }, { request, emitSurface });
    inFlight.set(executionId, cancel);
    signal?.addEventListener('abort', cancel, { once: true });
    try {
      return await promise;
    } finally {
      inFlight.delete(executionId);
      signal?.removeEventListener('abort', cancel);
    }
  }

  return {
    execute,
    resumeConfirmation: () => {
      throw new Error('remote tool executions are confirmed on the executing server');
    },
    cancel: ({ executionId }) => inFlight.get(executionId)?.(),
    getAuditRecord: () => null,
  };
}

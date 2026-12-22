import { nonEmptyString } from '@jini-ai/core/contracts/agents/proxy-provider-kit';
import { isNonArrayRecord } from '@jini-ai/core/records';
/**
 * Generic HTTP/SSE projection of the kernel RunLifecycle. The routes own no
 * agent, tool, or product vocabulary: a host optionally supplies `onStarted`
 * to attach its chosen driver after the lifecycle has durably recorded start.
 */
import { randomUUID } from 'node:crypto';
import { createApiError, type ApiError, type RunProtocolEvent, type RunStatus } from '@jini-ai/protocol';
import type { RunLifecycle, StartRunInput, Unsubscribe, UserMessageDelivery } from '../index.js';
import {
  withHostReporter,
  createSseStream,
  defineJsonRoute,
  err,
  jsonErrorResponse,
  lastEventCursor,
  ok,
  validationError,
  type ReportRouteInternalError,
  type Result,
  type RouteInputContext,
  type ServerMiddleware,
} from '@jini-ai/core/contracts/server';
import type { DaemonRouteHost } from './route-host.js';
import { gated, gatedJsonRoute, type DaemonRoute } from './route-table.js';
import { createCommitLatch } from './sse-commit.js';
import { toolResultMediaKey, toolResultMediaType, type ToolResultMediaStoreOptions } from '../tool-result-media-offload.js';
import { SSE_CHARSET_HEADERS } from './sse-wire.js';

/**
 * Diagnostic detail for an internal-error response the public API deliberately does not
 * disclose (SEC-005): spawn/storage/adapter failures can embed executable paths, working
 * directories, hostnames, or third-party provider text. The correlation id is the only thing
 * that crosses the boundary; the real `error` goes only to this host-owned sink so an operator
 * can still find and act on it.
 */
export interface RunInternalErrorContext {
  readonly source: 'run-auth' | 'run-start' | 'run-stream' | 'run-media';
  readonly runId: string;
  readonly correlationId: string;
  readonly error: unknown;
}

export interface RunCreateRequest {
  readonly contextRef: string;
  readonly agentId?: string;
  readonly idempotencyKey?: string;
}

export interface RunStartContext {
  readonly request: RunCreateRequest;
  readonly run: RunStatus;
  /** The lifecycle this driver must use for emitted events, cancellation observation, and terminal completion. */
  readonly lifecycle: RunLifecycle;
  /** Who started the run, as {@link RunHttpDeps.requireAuth} identified them. Absent without that hook. */
  readonly caller?: unknown;
}

/** A host's verdict on one request: let it through, with whoever it identified, or answer `error`. */
export type RunAuthDecision =
  | { readonly ok: true; readonly caller?: unknown }
  | { readonly ok: false; readonly error: ApiError };

/** Host-owned execution hook. It attaches a driver only after a durable run has been created. */
export type RunStartHandler = (context: RunStartContext) => Promise<void> | void;

export interface RunHttpDeps {
  readonly lifecycle: RunLifecycle;
  readonly onStarted?: RunStartHandler;
  /**
   * Checked before every run route mounted by {@link runRoutes}, including the event stream and media.
   * Omitted, the routes are as open as the host mounts them.
   */
  readonly requireAuth?: (required: { readonly request: Request }) => RunAuthDecision | Promise<RunAuthDecision>;
  /**
   * Delivers a message the human sent mid-run into that run's live agent — a host passes its
   * `AgentExecutor.sendUserMessage`. Omitted, every such message reports `'unsupported'`, so the
   * client falls back to interrupting the run and sending the text as the next turn. Attachment
   * turns use the explicit hook below, or report unsupported without sending anything.
   */
  readonly deliverUserMessage?: (input: RunMessageRequest) => UserMessageDelivery | Promise<UserMessageDelivery>;
  /** Explicit opt-in: legacy text-only hosts must never acknowledge a turn while discarding its files. */
  readonly deliverUserMessageWithAttachments?: (input: RunMessageRequest) => UserMessageDelivery | Promise<UserMessageDelivery>;
  /**
   * The store the lifecycle's `toolResultMedia` option saves screenshots to, so
   * `GET /api/runs/:runId/media/:mediaId` can serve the references it logs. Absent, that route answers 404.
   */
  readonly toolResultMedia?: Pick<ToolResultMediaStoreOptions, 'store'>;
  /** Required for direct handlers; {@link runRoutes} binds the host's reporter. */
  readonly reportInternalError: ReportRouteInternalError;
}

const INTERNAL_ERROR_MESSAGES: Readonly<Record<RunInternalErrorContext['source'], string>> = {
  'run-auth': 'Your sign-in could not be checked, so nothing was changed. Copy the request ID and report this problem.',
  'run-start': 'The agent could not be started. Check the run status before starting another task. Copy the request ID and report this problem.',
  'run-stream': 'The connection to run updates could not be opened. Check the run status before starting another task. Copy the request ID and report this problem.',
  'run-media': 'The image could not be read from the media store. Copy the request ID and report this problem.',
};

/**
 * Logs the real failure server-side and returns a stage-specific, correlation-id-bearing public error
 * (SEC-005: never the raw exception). `runId` is mandatory — both real call sites (`run-start`,
 * after a durably-created run's id is already known; `run-stream`, against an already-parsed path
 * parameter) always have one in hand, so an optional field with an unreachable "no runId" branch
 * was speculative flexibility no caller ever exercised.
 * @complexity O(1) time and space besides the injected diagnostic sink.
 */
function reportInternalError(
  { deps, source, error, runId }: { readonly deps: RunHttpDeps; readonly source: RunInternalErrorContext['source']; readonly error: unknown; readonly runId: string },
  _optional: Record<string, never> = {},
): ReturnType<typeof createApiError> {
  const message = INTERNAL_ERROR_MESSAGES[source];
  // The injected host reporter owns the incident and the caller-safe request ID.
  return deps.reportInternalError<Omit<RunInternalErrorContext, 'correlationId'>>({ report: { source, runId, error }, logSource: source, message });
}

export interface RunStartResponse {
  readonly run: RunStatus;
  readonly started: boolean;
}

export interface RunStatusResponse {
  readonly run: RunStatus;
}

export interface RunCancelResponse {
  readonly run: RunStatus;
}

function optionalString(body: Record<string, unknown>, key: string): string | undefined | null {
  const value = body[key];
  if (value === undefined) return undefined;
  return nonEmptyString({ value });
}

function parseRunCreate(input: RouteInputContext): Result<RunCreateRequest> {
  const bodyRecord = { value: input.body };
  if (!isNonArrayRecord(bodyRecord)) return err({ error: validationError({ message: 'body must be a JSON object' }) });
  const contextRef = optionalString(bodyRecord.value, 'contextRef');
  if (contextRef === undefined || contextRef === null) {
    return err({ error: validationError({ message: 'contextRef must be a non-empty string' }, { issues: [{ path: 'contextRef', message: 'required non-empty string' }] }) });
  }
  const agentId = optionalString(bodyRecord.value, 'agentId');
  const idempotencyKey = optionalString(bodyRecord.value, 'idempotencyKey');
  if (agentId === null || idempotencyKey === null) {
    return err({ error: validationError({ message: 'optional string fields must be non-empty when provided' }) });
  }
  return ok({
    value: {
      contextRef,
      ...(agentId === undefined ? {} : { agentId }),
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    }
  });
}

export interface RunMessageRequest {
  /** Generated at intake and passed unchanged to the executor's queue/consumption events. */
  readonly id?: string;
  readonly runId: string;
  readonly text: string;
  /** Opaque upload capabilities; the host must authorize and prepare every ref before delivery. */
  readonly attachmentIds?: readonly string[];
}

export interface RunMessageResponse {
  readonly id: string;
  readonly delivery: 'delivered';
}

/** Ceiling on one mid-run message, matching what a person can reasonably type or paste into a composer. */
export const RUN_MESSAGE_MAX_CHARS = 100_000;

/** Most attachment refs one mid-run message may carry. */
const MAX_ATTACHMENTS_PER_MESSAGE = 10;

/** An opaque upload capability: `attachment:` then 1-128 word characters or dashes, nothing path-shaped. */
function isAttachmentRef(ref: unknown): ref is string {
  return typeof ref === 'string' && /^attachment:[\w-]{1,128}$/u.test(ref);
}

/** `attachmentIds` is optional; when present it must be an array of at most ten well-formed refs, or the whole message is refused. */
function parseAttachmentIds(value: unknown): Result<readonly string[] | undefined> {
  if (value === undefined) return ok({ value: undefined });
  if (Array.isArray(value) && value.length <= MAX_ATTACHMENTS_PER_MESSAGE && value.every(isAttachmentRef)) return ok({ value });
  return err({ error: validationError({ message: 'attachmentIds must contain at most 10 opaque attachment refs' }) });
}

function parseRunMessage(input: RouteInputContext): Result<RunMessageRequest> {
  const parsedRunId = parseRunId(input);
  if (!parsedRunId.ok) return parsedRunId;
  const bodyRecord = { value: input.body };
  if (!isNonArrayRecord(bodyRecord)) return err({ error: validationError({ message: 'body must be a JSON object' }) });
  const text = optionalString(bodyRecord.value, 'text');
  if (text === undefined || text === null) {
    return err({ error: validationError({ message: 'text must be a non-empty string' }, { issues: [{ path: 'text', message: 'required non-empty string' }] }) });
  }
  if (text.length > RUN_MESSAGE_MAX_CHARS) {
    return err({ error: validationError({ message: `text must be at most ${RUN_MESSAGE_MAX_CHARS} characters` }, { issues: [{ path: 'text', message: 'too long' }] }) });
  }
  const attachmentIds = parseAttachmentIds(bodyRecord.value.attachmentIds);
  if (!attachmentIds.ok) return attachmentIds;
  return ok({ value: { runId: parsedRunId.value, text, ...(attachmentIds.value === undefined ? {} : { attachmentIds: attachmentIds.value }) } });
}

export interface RunListResponse {
  readonly runs: readonly RunStatus[];
}

/** Most runs one `GET /api/runs` answer may be asked to carry. */
export const RUN_LIST_MAX_LIMIT = 1000;

export interface RunListRequest {
  readonly contextRef?: string;
  readonly limit?: number;
  /** By start time. Omitted, runs keep the lifecycle's own order. */
  readonly order?: 'newest' | 'oldest';
}

function parseRunListContextRef(value: unknown): Result<Pick<RunListRequest, 'contextRef'>> {
  if (value === undefined) return ok({ value: {} });
  if (typeof value !== 'string' || value.length === 0) {
    return err({ error: validationError({ message: 'contextRef must be a non-empty string when provided' }, { issues: [{ path: 'contextRef', message: 'non-empty string when provided' }] }) });
  }
  return ok({ value: { contextRef: value } });
}

function parseRunListLimit(value: unknown): Result<Pick<RunListRequest, 'limit'>> {
  if (value === undefined) return ok({ value: {} });
  const limit = typeof value === 'string' && /^\d+$/u.test(value) ? Number(value) : 0;
  if (limit >= 1 && limit <= RUN_LIST_MAX_LIMIT) return ok({ value: { limit } });
  const message = `limit must be a whole number from 1 to ${RUN_LIST_MAX_LIMIT}`;
  return err({ error: validationError({ message }, { issues: [{ path: 'limit', message }] }) });
}

function parseRunListOrder(value: unknown): Result<Pick<RunListRequest, 'order'>> {
  if (value === undefined) return ok({ value: {} });
  if (value === 'newest' || value === 'oldest') return ok({ value: { order: value } });
  const message = 'order must be "newest" or "oldest"';
  return err({ error: validationError({ message }, { issues: [{ path: 'order', message }] }) });
}

function parseRunList(input: RouteInputContext): Result<RunListRequest> {
  const contextRef = parseRunListContextRef(input.query.contextRef);
  if (!contextRef.ok) return contextRef;
  const limit = parseRunListLimit(input.query.limit);
  if (!limit.ok) return limit;
  const order = parseRunListOrder(input.query.order);
  if (!order.ok) return order;
  return ok({ value: { ...contextRef.value, ...limit.value, ...order.value } });
}

function orderRuns({ runs, order, limit }: { readonly runs: readonly RunStatus[] } & Pick<RunListRequest, 'order' | 'limit'>): readonly RunStatus[] {
  // The lifecycle lists in creation order, so reversing first keeps newest-first right for equal start times.
  const ordered = order === undefined
    ? runs
    : order === 'oldest'
      ? [...runs].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
      : [...runs].reverse().sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
  return limit === undefined ? ordered : ordered.slice(0, limit);
}

function parseRunId(input: RouteInputContext): Result<string> {
  const runId = input.params.runId;
  return typeof runId === 'string' && runId.length > 0
    ? ok({ value: runId })
    : err({ error: validationError({ message: 'runId must be a non-empty path parameter' }) });
}

function parseRunCancel(input: RouteInputContext): Result<{ runId: string; reason?: string }> {
  const parsedRunId = parseRunId(input);
  if (!parsedRunId.ok) return parsedRunId;
  if (input.body === undefined || input.body === null) return ok({ value: { runId: parsedRunId.value } });
  const bodyRecord = { value: input.body };
  if (!isNonArrayRecord(bodyRecord)) return err({ error: validationError({ message: 'body must be a JSON object when provided' }) });
  const reason = optionalString(bodyRecord.value, 'reason');
  if (reason === null) return err({ error: validationError({ message: 'reason must be a non-empty string when provided' }) });
  return ok({ value: { runId: parsedRunId.value, ...(reason === undefined ? {} : { reason }) } });
}

/** Where the auth gate leaves the caller for the handler behind it. */
const RUN_CALLER_LOCAL = 'jiniRunCaller';

export const runStartRoute = defineJsonRoute<RunCreateRequest, RunStartResponse, RunHttpDeps, unknown>({
  method: 'post', path: '/api/runs', parse: parseRunCreate, handle: async ({ input, deps, context: caller }) => {
    const startInput: StartRunInput = input;
    const started = await deps.lifecycle.start({ contextRef: startInput.contextRef }, { ...startInput });
    if (started.started && deps.onStarted) {
      try {
        await deps.onStarted({ request: input, run: started.run, lifecycle: deps.lifecycle, ...(caller === undefined ? {} : { caller }) });
      } catch (error) {
        await deps.lifecycle.finish({ runId: started.run.id, status: 'failed', code: null, signal: null, resumable: false });
        return err({ error: reportInternalError({ deps, source: 'run-start', error, runId: started.run.id }) });
      }
    }
    // A host-owned driver may finish immediately (for example, a single-step
    // run). Return the lifecycle's current view rather than the snapshot
    // captured before invoking that driver.
    const run = (await deps.lifecycle.get({ runId: started.run.id })) ?? started.run;
    return ok({ value: { run, started: started.started } });
  }
}, { requireSameOrigin: true, successStatus: 201, ports: { authenticate: ({ locals }) => locals[RUN_CALLER_LOCAL] } });

/** `GET /api/runs` — lists runs, with optional `contextRef`, `limit` and `order` query parameters. */
export const runListRoute = defineJsonRoute<RunListRequest, RunListResponse, RunHttpDeps>({ method: 'get', path: '/api/runs', parse: parseRunList, handle: async ({ input, deps }) => {
  const runs = await deps.lifecycle.list({}, input.contextRef === undefined ? {} : { contextRef: input.contextRef });
  return ok({ value: { runs: orderRuns({ runs, order: input.order, limit: input.limit }) } });
} });

export const runStatusRoute = defineJsonRoute<string, RunStatusResponse, RunHttpDeps>({
  method: 'get', path: '/api/runs/:runId', parse: parseRunId, handle: async ({ input: runId, deps }) => {
    const run = await deps.lifecycle.get({ runId });
    return run === undefined ? err({ error: createApiError({ code: 'NOT_FOUND', message: `run "${runId}" was not found` }) }) : ok({ value: { run } });
  }
});

export const runCancelRoute = defineJsonRoute<{ runId: string; reason?: string }, RunCancelResponse, RunHttpDeps>({
  method: 'post', path: '/api/runs/:runId/cancel', parse: parseRunCancel, handle: async ({ input, deps }) => {
    const run = await deps.lifecycle.get({ runId: input.runId });
    if (run === undefined) return err({ error: createApiError({ code: 'NOT_FOUND', message: `run "${input.runId}" was not found` }) });
    return ok({ value: { run: await deps.lifecycle.cancel(input) } });
  }
}, { requireSameOrigin: true });

/**
 * `POST /api/runs/:runId/messages` — a message the human sent while the run is going. `202` when it
 * reached the live agent; `409 CONFLICT` with `details.delivery` (`'unsupported'` or
 * `'not-running'`) when it did not, which tells the client to retain the next-turn queue without canceling live work.
 * Acceptance is distinct from the UUID-attributed consumption receipt in the run stream.
 */
export const runMessageRoute = defineJsonRoute<RunMessageRequest, RunMessageResponse, RunHttpDeps>({
  method: 'post', path: '/api/runs/:runId/messages', parse: parseRunMessage, handle: async ({ input, deps }) => {
    const run = await deps.lifecycle.get({ runId: input.runId });
    if (run === undefined) return err({ error: createApiError({ code: 'NOT_FOUND', message: `run "${input.runId}" was not found` }) });
    const deliver = input.attachmentIds?.length ? deps.deliverUserMessageWithAttachments : deps.deliverUserMessage;
    const id = randomUUID();
    const delivery = deliver ? await deliver({ ...input, id }) : 'unsupported';
    if (delivery === 'delivered') return ok({ value: { delivery, id } });
    return err({ error: createApiError({ code: 'CONFLICT', message: `run "${input.runId}" did not take the message` }, { details: { delivery } }) });
  }
}, { requireSameOrigin: true, successStatus: 202 });

function streamFailureError(failure: Exclude<Awaited<ReturnType<RunLifecycle['stream']>>, { kind: 'ok' }>): ApiError {
  if (failure.kind === 'unknown-run') return createApiError({ code: 'NOT_FOUND', message: 'run was not found' });
  if (failure.kind === 'invalid-cursor') return createApiError({ code: 'BAD_REQUEST', message: `invalid replay cursor "${failure.requestedCursor}"` });
  return createApiError({ code: 'CONFLICT', message: `replay gap after cursor "${failure.requestedCursor}"` }, { details: { oldestAvailableCursor: failure.oldestAvailableCursor } });
}

/**
 * Opens `GET /api/runs/:runId/events`: canonical events as SSE, with `Last-Event-ID` reconnect support.
 *
 * Validate, commit, produce and hand off are separate events. The run's event source reports an unknown
 * run or a bad cursor itself, and delivers the whole replay before it says "subscribed", so the answer
 * cannot be chosen up front: the first of "an event arrives" (the stream) and "the source refused" (a
 * JSON error) becomes the answer ({@link createCommitLatch}). Replay frames are history already held in
 * memory, so they are queued without counting against the live-frame cap; a replay longer than the cap
 * is delivered whole instead of dropping the client. The stream has no heartbeat: this route never sent one.
 */
function openRunEventStream(
  { request, runId, deps, host }: { readonly request: Request; readonly runId: string; readonly deps: RunHttpDeps; readonly host: DaemonRouteHost },
  _optional: Record<string, never> = {},
): Promise<Response> {
  const latch = createCommitLatch();
  let unsubscribe: Unsubscribe | null = null;
  const stream = createSseStream<RunProtocolEvent>({ scheduler: host.scheduler }, {
    signal: request.signal, keepAliveMs: false, headers: SSE_CHARSET_HEADERS,
    isEndEvent: ({ event }) => event.kind === 'end',
    onClose: () => { const stop = unsubscribe; unsubscribe = null; stop?.(); },
  });
  let live = false;
  // An async closure so a source that throws before returning a promise is reported like one that rejects.
  void (async () => deps.lifecycle.stream({ runId, onEvent: (event) => {
    latch.commit({ response: stream.response });
    stream.send({ event }, { backlog: !live });
  } }, { afterCursor: lastEventCursor({ request }) }))()
    .then((subscribed) => {
      live = true;
      if (subscribed.kind !== 'ok') {
        stream.end();
        latch.commit({ response: jsonErrorResponse({ error: streamFailureError(subscribed) }) });
        return;
      }
      // The client may have left (or the live-frame cap been hit) while `stream()` was resolving: unsubscribe now instead of leaking it.
      if (stream.closed) subscribed.unsubscribe();
      else unsubscribe = subscribed.unsubscribe;
      latch.commit({ response: stream.response });
    })
    .catch((error: unknown) => {
      stream.end();
      // Reported either way. After the stream was committed only the stream can end; before that the client gets the generic answer.
      latch.commit({ response: jsonErrorResponse({ error: reportInternalError({ deps, source: 'run-stream', error, runId }) }) });
    });
  return latch.response;
}

/**
 * Path the run event stream is mounted at. Exported as a constant so a caller that needs to know
 * this route exists, such as a host's reverse-proxy forward list, references it rather than
 * restating the literal and later drifting from it.
 */
export const RUN_EVENTS_ROUTE_PATH = '/api/runs/:runId/events';

/** `GET /api/runs/:runId/events`. Deliberately no same-origin gate: this stream never had one, and an event source from another origin must still be answered. */
function runEventStreamRoute({ deps, host }: { readonly deps: RunHttpDeps; readonly host: DaemonRouteHost }): DaemonRoute {
  return gated({
    route: {
      method: 'GET', path: RUN_EVENTS_ROUTE_PATH,
      // The route table never matches an empty `:runId` segment, so `params.runId` is always a non-empty string here.
      handler: ({ request, params }) => openRunEventStream({ request, runId: params.runId!, deps, host }),
    },
    gates: [],
  });
}

/** Path a run's offloaded tool-result images are served at; see the lifecycle option `toolResultMedia`. */
export const RUN_MEDIA_ROUTE_PATH = '/api/runs/:runId/media/:mediaId';

/**
 * Headers for a stored screenshot. The type comes from the media id's extension, which only ever
 * names PNG, JPEG, GIF or WebP, and `nosniff` plus a sandboxing CSP stop a browser treating the
 * bytes as a page on the daemon's origin. Objects are write-once under a fresh id, so they never change.
 */
function mediaHeaders({ contentType, size }: { readonly contentType: string; readonly size: number }): Record<string, string> {
  return {
    'content-type': contentType,
    'content-length': String(size),
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'; sandbox",
    'cache-control': 'private, max-age=31536000, immutable',
  };
}

async function readRunMedia({ runId, mediaId, deps }: { readonly runId: string; readonly mediaId: string; readonly deps: RunHttpDeps }): Promise<Response> {
  const notFound = () => jsonErrorResponse({ error: createApiError({ code: 'NOT_FOUND', message: `run media "${mediaId}" was not found` }) });
  const store = deps.toolResultMedia?.store;
  const key = toolResultMediaKey({ runId, mediaId });
  const contentType = toolResultMediaType({ mediaId });
  if (store === undefined || key === undefined || contentType === undefined) return notFound();
  let bytes: Uint8Array | null;
  try {
    bytes = await store.get({ key });
  } catch (error) {
    return jsonErrorResponse({ error: reportInternalError({ deps, source: 'run-media', error, runId }) });
  }
  if (bytes === null) return notFound();
  // Copy the exact view into an ArrayBuffer accepted by both DOM and Node Response bodies.
  return new Response(new Uint8Array(bytes).buffer, { status: 200, headers: mediaHeaders({ contentType, size: bytes.byteLength }) });
}

/**
 * `GET /api/runs/:runId/media/:mediaId`. Gated like the event stream it belongs to: an `<img>` on
 * another origin that renders the run's events must still load its pictures. The run record is not
 * required, so a screenshot in a finished, evicted run's saved history stays readable.
 */
function runMediaRoute({ deps }: { readonly deps: RunHttpDeps }): DaemonRoute {
  return gated({
    route: {
      method: 'GET', path: RUN_MEDIA_ROUTE_PATH,
      // The route table never matches an empty segment, so both params are non-empty strings here.
      handler: ({ params }) => readRunMedia({ runId: params.runId!, mediaId: params.mediaId!, deps }),
    },
    gates: [],
  });
}

function requireAuthMiddleware(
  { requireAuth, deps }: { readonly requireAuth: NonNullable<RunHttpDeps['requireAuth']>; readonly deps: RunHttpDeps },
): ServerMiddleware {
  return async ({ request, locals, next }) => {
    let decision: RunAuthDecision;
    try {
      decision = await requireAuth({ request });
    } catch (error) {
      return jsonErrorResponse({ error: reportInternalError({ deps, source: 'run-auth', error, runId: 'none' }) });
    }
    if (!decision.ok) return jsonErrorResponse({ error: decision.error });
    locals[RUN_CALLER_LOCAL] = decision.caller;
    return next();
  };
}

/** Puts the host's auth check in front of each route's own gates. */
function authGated({ routes, deps }: { readonly routes: DaemonRoute[]; readonly deps: RunHttpDeps }): DaemonRoute[] {
  const { requireAuth } = deps;
  if (requireAuth === undefined) return routes;
  const gate = { name: 'require-auth', middleware: requireAuthMiddleware({ requireAuth, deps }) } as const;
  return routes.map((route) => ({ ...gated({ route, gates: [gate] }), gates: [gate.name, ...route.gates] }));
}

/**
 * The create/list/status/cancel/message JSON endpoints and the SSE event stream as one run transport, as data.
 * Internal failures go through the host's reporter.
 */
export function runRoutes({ deps, host }: { readonly deps: Omit<RunHttpDeps, 'reportInternalError'>; readonly host: DaemonRouteHost }, _optional: Record<string, never> = {}): DaemonRoute[] {
  const routeDeps = withHostReporter({ deps, host });
  return authGated({ deps: routeDeps, routes: [
    gatedJsonRoute({ spec: runStartRoute, deps: routeDeps, host }),
    gatedJsonRoute({ spec: runListRoute, deps: routeDeps, host }),
    gatedJsonRoute({ spec: runStatusRoute, deps: routeDeps, host }),
    gatedJsonRoute({ spec: runCancelRoute, deps: routeDeps, host }),
    gatedJsonRoute({ spec: runMessageRoute, deps: routeDeps, host }),
    runEventStreamRoute({ deps: routeDeps, host }),
    runMediaRoute({ deps: routeDeps }),
  ] });
}

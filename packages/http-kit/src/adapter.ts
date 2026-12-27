import { assertRequestFactsPort, bindRequestDeps, withResponseSignal, routeRequestInput, routeBodyRefusal, writeBodyRefusal, applyAdmittedResponseHeaders, applyResponseHeaders } from './adapter-request.js';
/**
 * The module's top orchestration layer: wires request parsing, the same-origin guard, a route's
 * `handle`, and response serialization into a single Express route handler. This is the only
 * file in the module that knows about Express `req`/`res` on the mounting side.
 */
import type { Express, Request, Response } from 'express';
import { ClientFacingError, guardSameOrigin, httpFallbackCopy, internalErrorMessage, isRouteReply, recordUnreportedRouteIncident, routeErrorOutcome, routeHandlerReporter, routePolicyVerdict, statusForError, type JsonRouteAuthorize, type RouteReply, type Result, type RouteHostInternalErrorContext, type RouteErrorPorts, type RouteHostContext, type ServerApiError } from '@jini-ai/core/contracts/server';
import { formatIncidentCopy, UNAVAILABLE_ERROR_ID, type DescribedFailure, type OperationVerdict } from '@jini-ai/core/errors/reporter';
import { reportRouteInternalError } from './internal-error.js';
import { CLIENT_DISCONNECTED, httpRouteAttributes, recordHttpFailure, recordReplacedFailure, runForwardingPolicy, runHttpRoute } from './reporter-internal-error.js';
import { sendApiError, type ApiErrorResponseWriter } from './response.js';
import type { RequestWithOriginHeaders } from '@jini-ai/core';
import type { JsonRoutePorts, JsonRouteSpec, RouteMountOptions, RouteRequestOptIns, RouteDepsSource } from './types.js';

/**
 * Combines required route fields and optional settings into a fresh spec while pinning its generic
 * parameters at the definition site so callers do not have to repeat them. Optional settings take
 * precedence. The returned spec is consumed by `mountJsonRoute` (live)
 * and by tests (direct invocation of `route.parse` / `route.handle`).
 * @param optionalArgs - Origin/success policy, body ceiling and optional injected host ports.
 * @returns A fresh route spec; never mutates either argument.
 * @complexity O(1) time/space for the fixed spec fields.
 */
export function defineJsonRoute<Input, Output, Deps, Context = undefined>(requiredArgs: Omit<JsonRouteSpec<Input, Output, Deps, Context>, 'requireSameOrigin' | 'successStatus' | 'ports' | 'maxBodyBytes'>, optionalArgs: Pick<JsonRouteSpec<Input, Output, Deps, Context>, 'requireSameOrigin' | 'successStatus' | 'ports' | 'maxBodyBytes' | keyof RouteRequestOptIns> = {}
): JsonRouteSpec<Input, Output, Deps, Context> {
  return { ...requiredArgs, ...optionalArgs };
}

/**
 * Mounts one JsonRouteSpec on an Express app. The Adapter is the only code here that knows
 * about req/res; the route's parse and handle functions operate on `RouteInputContext` and
 * `Deps` respectively, so they are unit testable without Express. Optional host ports preserve
 * workspace/auth/error policy without coupling this toolkit to a domain. An origin context is
 * required only for routes that opt into the same-origin guard.
 * @returns Void; registers one handler, without starting a listener.
 * @complexity O(1) setup and per-request overhead, plus parsing, host ports and handling.
 */
export function mountJsonRoute<Input, Output, Deps, Context = undefined>(required: { readonly app: Express; readonly spec: JsonRouteSpec<Input, Output, Deps, Context>; readonly adapter?: RouteHostContext } & RouteDepsSource<Deps>, optional: RouteMountOptions<Deps> = {}
): void {
  const { app, spec, adapter } = required;
  const resolveDeps = bindRequestDeps(required, optional);
  assertRequestFactsPort({ spec });
  // Read once at mount: the per-request callback stays within the complexity budget.
  const onReturnedError = spec.ports?.onReturnedError;
  // The mode is chosen here, once per mount (never per request), so two requests of one host can
  // never take different incident paths: reporter mode when the host passed `errors`, else legacy.
  const errors = adapter?.errors;
  // `optional.bodyParsers` run between the path and this handler, for this one route only.
  app[spec.method](spec.path, ...(optional.bodyParsers ?? []), (req: Request, res: Response) =>
    withResponseSignal({ res, serve: (signal) => {
      const call: ExpressRouteCall<Input, Output, Deps, Context> = { req, res, spec, resolveDeps, mountOptions: optional, adapter, onReturnedError, signal };
      return errors ? reporterServe(call, { errors }) : legacyServe(call);
    } }),
  );
}

/** One request through `mountJsonRoute`: everything a mode needs, gathered once by the callback. */
interface ExpressRouteCall<Input, Output, Deps, Context> {
  readonly req: Request;
  readonly res: Response;
  readonly spec: JsonRouteSpec<Input, Output, Deps, Context>;
  readonly resolveDeps: (facts: { req: Request; res: Response }) => Deps;
  readonly mountOptions: Pick<RouteMountOptions, 'preserveHostErrorRouting' | 'operationTemplates'>;
  readonly adapter: RouteHostContext | undefined;
  readonly onReturnedError: JsonRoutePorts<Deps, Context>['onReturnedError'];
  readonly signal: AbortSignal;
}

/**
 * What the route decided, before anything is written: the verdict the operation ends with and the
 * adapter-owned write that answers it. Keeping the write a closure is what lets reporter mode end
 * the operation first and write second; legacy mode simply calls it at once.
 */
interface ExpressAnswer {
  readonly write: () => void;
  readonly verdict: OperationVerdict;
  readonly forwarded?: { readonly error: unknown };
}

const COMPLETED: OperationVerdict = { outcome: 'completed', failed: false };
const REFUSED: OperationVerdict = { outcome: 'refused', failed: false };
const FAILED: OperationVerdict = { outcome: 'failed', failed: true };
const noWrite = (): void => {};

/** Stamps the status the write will send on the verdict, so the operation ends with `http.status_code`. */
function answer({ verdict, status, write }: { readonly verdict: OperationVerdict; readonly status: number; readonly write: () => void }): ExpressAnswer {
  return { write, verdict: { ...verdict, attributes: { ...verdict.attributes, 'http.status_code': status } } };
}

/** Legacy mode (no `errors`): today's flow, every write at once, the SEC-005 sink on a throw. */
async function legacyServe<Input, Output, Deps, Context>(call: ExpressRouteCall<Input, Output, Deps, Context>): Promise<void> {
  const { res, spec, adapter } = call;
  try {
    (await serveExpressRoute(call)).write();
  } catch (e) {
    sendRouteException({ res, spec, adapter, error: e });
  }
}

/**
 * Reporter mode: the request is one `http.route` operation. `runOperation` settles the work and
 * ends the operation exactly once, and only then does the adapter write: the operation's owner is
 * `runOperation`, the answer's owner is this function. A thrown failure is described by the
 * reporter (one ID, one host record, one tracker report); `onInternalError` is never called here.
 */
async function reporterServe<Input, Output, Deps, Context>(call: ExpressRouteCall<Input, Output, Deps, Context>, { errors }: { readonly errors: RouteErrorPorts }): Promise<void> {
  const run = await runHttpRoute({
    errors, signal: call.signal, attributes: httpRouteAttributes(call.spec, { params: call.req.params, operationTemplates: call.mountOptions.operationTemplates }), work: () => tracedServe(call, { errors }),
  });
  if (run.ok && run.value.forwarded) throw run.value.forwarded.error;
  // A client that already went away gets nothing: a cancelled run, and equally a real failure
  // recorded after the disconnect, have nobody to answer.
  if ('cancelled' in run || call.signal.aborted) return;
  const write = run.ok ? run.value.write : () => writeFailure({ res: call.res, failure: run.failure });
  deliver({ call, write }, { errors });
}

async function tracedServe<Input, Output, Deps, Context>(call: ExpressRouteCall<Input, Output, Deps, Context>, { errors }: { readonly errors: RouteErrorPorts }): Promise<ExpressAnswer> {
  try {
    return await serveExpressRoute(call);
  } catch (error) {
    const onError = call.spec.ports?.onError;
    // No host policy: the throw reaches `runOperation`, whose reporter classifies it (a
    // ClientFacingError or catalog refusal, else one incident).
    if (!onError) throw error;
    return hostPolicyAnswer({ call, error, onError }, { errors });
  }
}

/**
 * An explicit host error port answers BEFORE the reporter classifies anything, exactly as in legacy
 * mode (it also wins over ClientFacingError). The Express port writes to `res` itself, so it is the
 * one exception to end-before-write: it runs inside the operation, is called once, and the verdict
 * comes from the status it actually set. If the policy throws, that failure is recorded as its own
 * incident and the ORIGINAL error is rethrown, so the reply (if headers are still unsent) carries
 * the original's ID rather than the policy's.
 */
function hostPolicyAnswer<Input, Output, Deps, Context>(
  { call, error, onError }: { readonly call: ExpressRouteCall<Input, Output, Deps, Context>; readonly error: unknown; readonly onError: NonNullable<JsonRoutePorts<Deps, Context>['onError']> },
  { errors }: { readonly errors: RouteErrorPorts },
): ExpressAnswer {
  // The route's static headers are already on `res`: `serveExpressRoute` set them before any gate ran.
  const { res } = call;
  try {
    onError({ res, error });
  } catch (policyError) {
    if (call.mountOptions.preserveHostErrorRouting) {
      // Express owns the forwarded policy failure. A replaced original still belongs to this route.
      recordReplacedFailure({ reporter: errors.reporter, error, policyError, step: 'Handle HTTP route error' });
      return { verdict: FAILED, write: noWrite, forwarded: { error: policyError } };
    }
    recordHttpFailure({ reporter: errors.reporter, error: policyError, step: 'Answer with host error policy' });
    throw error;
  }
  return answer({ verdict: routePolicyVerdict({ answer: res, status: res.statusCode, error, reporter: errors.reporter }), status: res.statusCode, write: noWrite });
}

/**
 * Runs the adapter-owned write after the operation ended. A write that throws (a body that will not
 * serialize, a socket that refuses) is transport-owned: it is recorded once, never a new route
 * operation and never a reason to run the handler again; the caller still gets an answer when
 * nothing was sent yet, else the half-written response is destroyed.
 */
function deliver<Input, Output, Deps, Context>({ call, write }: { readonly call: ExpressRouteCall<Input, Output, Deps, Context>; readonly write: () => void }, { errors }: { readonly errors: RouteErrorPorts }): void {
  const { res, spec } = call;
  try {
    // The route's static (and admitted) headers are already on `res`: `serveExpressRoute` set them
    // before its gates, in merge order, so an admitted header still wins over a static one of the same name.
    write();
  } catch (writeError) {
    if (!res.headersSent && call.mountOptions.preserveHostErrorRouting && spec.ports?.onError) {
      const onError = spec.ports.onError;
      runForwardingPolicy({ policy: () => onError({ res, error: writeError }), reporter: errors.reporter, error: writeError, step: `Write ${spec.method.toUpperCase()} ${spec.path} response` });
      return;
    }
    const errorId = recordHttpFailure({ reporter: errors.reporter, error: writeError, step: `Write ${spec.method.toUpperCase()} ${spec.path} response` });
    const id = errorId ?? UNAVAILABLE_ERROR_ID;
    const fallback = httpFallbackCopy({ method: spec.method });
    const error: ServerApiError = { code: 'INTERNAL_ERROR', message: formatIncidentCopy({ message: `${fallback.message} ${fallback.action}`, reference: id }), requestId: id };
    if (res.headersSent) res.destroy?.();
    else sendApiError({ res, status: 500, error });
  }
}

/**
 * The reporter's answer: a refusal's own status and safe words (no ID), or an incident's 500 with
 * the original incident ID as `requestId`. Once headers are out (a host policy wrote, then threw)
 * nothing is answered a second time; an unfinished response is destroyed instead.
 */
function writeFailure({ res, failure }: { readonly res: Response; readonly failure: DescribedFailure }): void {
  if (res.headersSent) {
    if (!res.writableEnded) res.destroy?.();
    return;
  }
  sendApiError({ res, status: failure.status, error: failure.error });
}

/**
 * Parse, authorize, handle and answer, after the pre-parse gates admitted the request (those gates now
 * run here too), deciding the answer without writing it (`write` does). Split out of the per-request
 * callback only to keep it within the complexity budget, and so reporter mode can end the operation
 * before that write.
 * Gate order: static headers → request-scoped deps → raw input → body cap → workspace → admitted
 * headers → origin → authenticate → parse → handle. Setting a header is not a write on the wire, so
 * reporter mode still ends the operation before anything is sent.
 * Not awaited-before-handle: `parse` and `authorize` are synchronous, so `handle` still starts in
 * the same tick as before the split (adapter-pins.test.ts pins that a disconnect right after dispatch
 * reaches `handle`'s signal).
 */
async function serveExpressRoute<Input, Output, Deps, Context>(call: ExpressRouteCall<Input, Output, Deps, Context>): Promise<ExpressAnswer> {
  const { req, res, spec, adapter, onReturnedError, signal } = call;
  applyResponseHeaders({ res, headers: spec.responseHeaders });
  // Once per request, before every gate: the ports and `handle` see this request's bound deps.
  const deps = call.resolveDeps({ req, res });
  const raw = routeRequestInput({ req, spec, deps });
  const tooLarge = routeBodyRefusal({ req, spec });
  if (tooLarge) return answer({ verdict: REFUSED, status: statusForError({ error: tooLarge.error }), write: () => writeBodyRefusal({ res, spec, refusal: tooLarge }) });
  if (spec.ports?.workspace) await spec.ports.workspace({ raw, deps });
  applyAdmittedResponseHeaders({ res, raw, spec });
  const crossOrigin = routeOriginRefusal({ req, spec, adapter });
  if (crossOrigin) return refusalAnswer({ res, error: crossOrigin });
  let context: Context | undefined;
  if (spec.ports?.authenticate) context = await spec.ports.authenticate({ raw, res, deps });
  const parsed = spec.parse(raw);
  if (!parsed.ok) return returnedFailureAnswer({ res, onReturnedError, error: parsed.error, phase: 'parse' }, returnedFailureOptions(call));
  const authorize = routeAuthorize({ ports: spec.ports, deps, context });
  const reporter = routeHandlerReporter({ reportInternalError: reportRouteInternalError, method: spec.method, path: spec.path }, { host: adapter });
  const result = await spec.handle({ input: parsed.value, deps, context, authorize }, { signal, reporter });
  return routeResultAnswer({ res, result, spec: { successStatus: spec.successStatus, onReturnedError }, signal }, returnedFailureOptions(call));
}

/** The origin gate's refusal: its own status and core's words, written by the adapter (the body cap has `writeBodyRefusal`). */
function refusalAnswer({ res, error }: { readonly res: Response; readonly error: ServerApiError }): ExpressAnswer {
  const status = statusForError({ error });
  return answer({ verdict: REFUSED, status, write: () => sendApiError({ res, status, error }) });
}

/**
 * The `authorize` a handler calls. The route chooses where authorization occurs: reads may
 * authorize before validation, while writes must reject an inconsistent tenant target before
 * asking for a permission. A by-id route's scope (`entityId`) reaches the host port; an id-free
 * call reaches it with the required arguments alone, exactly as before scopes existed. Likewise an
 * `entityType` reaches it only when the handler named one (list-style permissions name none).
 * @complexity O(1) plus the injected host authorizer.
 */
export function routeAuthorize<Deps, Context>({ ports, deps, context }: {
  readonly ports: JsonRoutePorts<Deps, Context> | undefined;
  readonly deps: Deps;
  readonly context: Context | undefined;
}, _optional: Record<string, never> = {}): JsonRouteAuthorize {
  return async ({ permission, entityType }, scope) => {
    if (!ports?.authorize) throw new Error('JSON route authorizer is required');
    const required = { context, deps, permission, ...(entityType === undefined ? {} : { entityType }) };
    await (scope ? ports.authorize(required, scope) : ports.authorize(required));
  };
}

export function allowRouteOrigin({ req, res, spec, adapter }: {
  readonly req: RequestWithOriginHeaders;
  readonly res: ApiErrorResponseWriter;
  readonly spec: Pick<JsonRouteSpec<unknown, unknown, unknown>, 'requireSameOrigin'>;
  readonly adapter: RouteHostContext | undefined;
}, _optional: Record<string, never> = {}): boolean {
  const error = routeOriginRefusal({ req, spec, adapter });
  if (!error) return true;
  sendApiError({ res, status: statusForError({ error }), error });
  return false;
}

/** Shared same-origin decision. Each mount owns its write timing; `undefined` admits. */
function routeOriginRefusal({ req, spec, adapter }: {
  readonly req: RequestWithOriginHeaders;
  readonly spec: Pick<JsonRouteSpec<unknown, unknown, unknown>, 'requireSameOrigin'>;
  readonly adapter: RouteHostContext | undefined;
}): ServerApiError | undefined {
  if (!spec.requireSameOrigin) return undefined;
  if (!adapter) throw new Error('same-origin adapter context is required');
  const verdict = guardSameOrigin({ req, origin: adapter });
  return verdict.ok ? undefined : verdict.error;
}

function routeResultAnswer<Output>({ res, result, spec, signal }: {
  readonly res: Response;
  readonly result: Result<Output>;
  readonly spec: { readonly successStatus: number | undefined; readonly onReturnedError: JsonRoutePorts<unknown>['onReturnedError'] };
  readonly signal: AbortSignal;
}, options: ReturnedFailureOptions): ExpressAnswer {
  // `signal` can only have been aborted by `onResponseClose` firing while the `await spec.handle`
  // in `serveExpressRoute` was pending — nothing here runs concurrently with it — so this
  // unambiguously means the client was already gone before any response was sent. Writing one now
  // would be wasted work at best and, worse, would route a benign disconnect into the SEC-005
  // catch as a false internal error if the socket rejects the write.
  if (signal.aborted) return { verdict: CLIENT_DISCONNECTED, write: noWrite };
  if (!result.ok) return returnedFailureAnswer({ res, onReturnedError: spec.onReturnedError, error: result.error, phase: 'handle' }, options);
  const value = result.value;
  const candidate = { value };
  if (isRouteReply(candidate)) {
    const { value: reply } = candidate;
    return answer({ verdict: COMPLETED, status: reply.status, write: () => sendRouteReply({ res, reply }) });
  }
  const status = spec.successStatus ?? 200;
  // A no-content status forbids a body: end the response instead of serializing `result.value`
  // through `res.json`, matching hand-mounted handlers that answered `res.status(204).end()`.
  if (NO_CONTENT_STATUSES.has(status)) return answer({ verdict: COMPLETED, status, write: () => { res.status(status).end(); } });
  return answer({ verdict: COMPLETED, status, write: () => { res.status(status).json(value); } });
}

type ReturnedFailureOptions = { method: string; reporter: RouteErrorPorts['reporter'] | undefined };

function returnedFailureOptions({ spec, adapter }: { spec: { method: string }; adapter: RouteHostContext | undefined }): ReturnedFailureOptions {
  return { method: spec.method, reporter: adapter?.errors?.reporter };
}

/** Keep the registered return-error writer, giving it only the admitted error and reference. */
function returnedFailureAnswer(
  { res, onReturnedError, error, phase }: {
    readonly res: Response; readonly onReturnedError: JsonRoutePorts<unknown>['onReturnedError'];
    readonly error: ServerApiError; readonly phase: 'parse' | 'handle';
  },
  { method, reporter }: ReturnedFailureOptions,
): ExpressAnswer {
  const outcome = routeErrorOutcome({ answer: error });
  const internal = error.code === 'INTERNAL_ERROR' && outcome !== 'refused';
  const safe = internal && outcome === undefined && reporter ? recordUnreportedRouteIncident({ method, reporter }) : error;
  const status = statusForError({ error: safe });
  return answer({ verdict: internal ? FAILED : REFUSED, status, write: () => {
    if (onReturnedError) onReturnedError({ res, error: safe, status, phase });
    else sendApiError({ res, status, error: safe });
  } });
}

/**
 * A handler's explicit `routeReply`: its headers, its status, and its JSON body — or, with no body, a
 * bare `send()` (no content type, never JSON `null`), which a 204/304 must be.
 */
function sendRouteReply({ res, reply }: { readonly res: Response; readonly reply: RouteReply }, _optional: Record<string, never> = {}): void {
  applyResponseHeaders({ res, headers: reply.headers });
  if (reply.body === undefined) {
    res.status(reply.status).send();
    return;
  }
  res.status(reply.status).json(reply.body);
}

/** Success statuses that must carry no response body (RFC 9110 §15.3.5, §15.3.6, §15.4.5). */
const NO_CONTENT_STATUSES: ReadonlySet<number> = new Set([204, 205, 304]);

export function sendRouteException<Deps, Context>({ res, spec, adapter, error: e }: {
  readonly res: Response;
  readonly spec: Pick<JsonRouteSpec<unknown, unknown, Deps, Context>, 'method' | 'path' | 'ports'>;
  readonly adapter: RouteHostContext | undefined;
  readonly error: unknown;
}, _optional: Record<string, never> = {}): void {
  // An explicit host error port owns exception classification and serialization, including
  // its guard rejections. Hosts without it retain the SEC-005 policy below unchanged.
  if (spec.ports?.onError) {
    spec.ports.onError({ res, error: e });
    return;
  }
  // A route (or something it called) already classified this failure as safe to disclose —
  // see `ClientFacingError`'s own doc. Sent verbatim, at its own status; never routed to the
  // SEC-005 sink below, because nothing unanticipated happened.
  if (e instanceof ClientFacingError) {
    sendApiError({ res, status: statusForError({ error: e.apiError }), error: e.apiError });
    return;
  }
  // SEC-005. This catch exists for exceptions no route anticipated, which makes it precisely
  // the path most likely to be holding something private: a driver error naming a database
  // file, a connection string, a credential a provider echoed back. Serializing `e.message`
  // into the response handed all of that to the caller — and because `health.ts`'s probes are
  // mounted ahead of the security middleware and exempted from the bearer gate, an unauthorized
  // caller could read it too, simply by getting a readiness dependency to fail. The real error
  // still reaches the operator through the sink, correlated to what the caller was told.
  // Exceptions can echo credentials: the host sink gets the original; the default line prints class and code only.
  const apiError = reportRouteInternalError<Omit<RouteHostInternalErrorContext, 'correlationId'>>({
    report: { method: spec.method, path: spec.path, error: e },
    logSource: `${spec.method.toUpperCase()} ${spec.path}`,
    message: internalErrorMessage({ method: spec.method }),
  }, { onInternalError: adapter?.onInternalError });
  sendApiError({ res, status: 500, error: apiError });
}

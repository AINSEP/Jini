import type { AuthorizeFn } from '@jini-ai/core/contracts/events';
import type { JsonRouteAuthorizeScope, RouteInputContext, RouteRequestFacts, ServerApiError } from '@jini-ai/core/contracts/server';
import type { ErrorReporter } from '@jini-ai/core/errors/reporter';
import type { RouteRefusalError } from '@jini-ai/core/errors/route-refusal';

/** Host objects are opaque: no framework, ambient environment or product service enters the policy. */
export interface AdminHostTypes {
  response: object;
  request: unknown;
  principal: { id: string };
  failure: object;
  bodyParser: unknown;
}
export interface AdminJsonRoutePortDeps { workspaceId: string; authorize: AuthorizeFn }
export interface SessionCredentialGate { readonly message: string; readonly permission: string }
export type AdminReporter = Pick<ErrorReporter, 'record'>;

export interface AdminRoutePorts<H extends AdminHostTypes> {
  workspace(required: { raw: RouteInputContext; deps: AdminJsonRoutePortDeps }): void;
  authenticate(required: { raw: RouteInputContext; res: H['response']; deps: AdminJsonRoutePortDeps }): H['principal'] | undefined;
  authorize(required: { context: H['principal'] | undefined; deps: AdminJsonRoutePortDeps; permission: string; entityType?: string }, optional?: JsonRouteAuthorizeScope): Promise<void>;
  onError(required: { res: H['response']; error: unknown }): void;
  onReturnedError(required: { res: H['response']; error: ServerApiError; status: number; phase: 'parse' | 'handle' }): void;
  requestFacts(required: { req: H['request']; deps: AdminJsonRoutePortDeps }): RouteRequestFacts;
  payloadTooLarge?: (required: { res: H['response']; maxBytes: number }) => void;
}

export interface AdminRequestHostPorts<H extends AdminHostTypes> {
  /** The host decides which mounted paths carry workspace scope. */
  isWorkspaceScoped(required: { path: string }, optional?: Record<string, never>): boolean;
  /** Read the host's workspace selector; nullish values normalize to an empty ID before comparison. */
  requestedWorkspaceId(required: { raw: RouteInputContext }, optional?: Record<string, never>): unknown;
  /** Default caller-safe reply when a requested workspace differs from the mounted workspace. */
  defaultWorkspaceRefusal(required: AdminWorkspaceRefusalArgs, optional?: Record<string, never>): { status: number; body: unknown };
  refusal(required: { reply: { status: number; body: unknown } }): Error;
  refusalFor(required: { error: unknown }): RouteRefusalError | undefined;
  hasPrincipal(required: { res: H['response'] }): boolean;
  getPrincipal(required: { res: H['response'] }): H['principal'];
  recordFacts(required: { res: H['response']; principal: H['principal'] }): void;
  requireSession(required: { res: H['response']; gate: SessionCredentialGate }): void;
  grantAuthorize(required: { res: H['response'] }): AuthorizeFn | undefined;
  writeWorkspaceRefusal(required: { res: H['response']; reply: AdminWorkspaceRefusalReply }): void;
  writeRefusal(required: { res: H['response']; error: RouteRefusalError }): void;
  sendFailure(required: { res: H['response']; error: unknown; reporter?: AdminReporter }, optional?: H['failure']): void;
  operationFailure(required: { res: H['response']; error: unknown; reporter?: AdminReporter }, optional?: H['failure']): void;
  writeReturnedFailure: AdminRoutePorts<H>['onReturnedError'];
  requestFacts: AdminRoutePorts<H>['requestFacts'];
  missingPrincipal(required: Record<string, never>): Error;
  forbidden(required: AdminForbiddenArgs): { status: number; body: unknown };
}

/** `"guarded"` is `authorizeOrRespond` (a publishing credential answers from its grant);
 * `"direct"` is `authorizeDirectOrRespond`, for routes that never consulted that override —
 * switching them is an authorization change for the owner, not part of a move. */
export type AdminRouteAuthorization = "guarded" | "direct";

/** Per-mount port choices. Every field defaults to the behaviour the hand-written routes had. */
export interface AdminJsonRouteMountOptions<H extends AdminHostTypes> {
  /** Per-route `sendAdminFailure` options (operation, status…). */
  failure?: H["failure"];
  /** The mount-wide decision source; absent means `"guarded"`. */
  authorization?: AdminRouteAuthorization;
  /** Per-permission exceptions to {@link AdminJsonRouteMountOptions.authorization}, keyed by the
   *  permission a spec asks for. A route whose hand-written version answered two checks from two
   *  sources (Menus update-tree: `admin.menus.update` direct, the raw-HTML permission guarded) keeps
   *  both decisions this way instead of forcing one mode on every check. */
  authorizationByPermission?: Readonly<Record<string, AdminRouteAuthorization>>;
  /** Opt-in: a request with no session principal reaches `parse` instead of failing in
   *  `authenticate`. Refused together with {@link AdminJsonRouteMountOptions.sessionCredentialOnly}. Only for routes whose hand-written version refused a bad body BEFORE reading the
   *  principal (so that 400 still wins); the spec must call `authorize` before any side effect,
   *  because that is where the missing principal then fails closed. */
  deferMissingPrincipal?: boolean;
  /** Opt-in: register the handler through `asyncRoute` (named `forwardRejection`), as the
   *  hand-written route was. A rejection that escapes the spec adapter (its own error answer
   *  failing) then reaches `next(error)` and the app's error middleware instead of leaving the
   *  request open; the route-table pin sees the same registration as before the move. */
  forwardRejection?: boolean;
  /** Opt-in (rv1124e FIX 4): an unexpected failure that no `failureFor` claims is rethrown out of `onError`
   *  instead of becoming the generic redacted 500, so `forwardRejection`'s `asyncRoute` hands it to
   *  `next(error)` exactly as the hand-written route did (the app's error middleware picks the status,
   *  including a 4xx `status` passthrough, and sets `res.locals.routeError`). Refusals and failures a
   *  `failureFor` claims (a handler-local catch's own copy) still answer here. Implies `forwardRejection`. */
  forwardUncaughtErrors?: boolean;
  /** Refuse every credential but a session with `rejectUnlessSessionCredential`'s exact 403, in
   *  `authenticate` — after the workspace 404, before parse, authorization or any side effect.
   *  Not combinable with {@link AdminJsonRouteMountOptions.deferMissingPrincipal} (refused at registration):
   *  a deferred missing principal would skip this gate, and gating first would throw on the missing
   *  credential kind and defeat the deferral. No hand-written route needed both. */
  sessionCredentialOnly?: SessionCredentialGate;
  /** The route's own denial reply (media where-used/import-url), instead of `authorizeOrRespond`'s
   *  403 body. Given the decision that was denied; whatever it answers is written as-is. */
  forbidden?: (args: AdminForbiddenArgs) => { status: number; body: unknown };
  /** Per-error failure options (agent-plugins memory: a Node system error has its own operation and
   *  copy); `undefined` keeps {@link AdminJsonRouteMountOptions.failure}. */
  failureFor?: (error: unknown) => H["failure"] | undefined;
  /** `"route"` (default) is `sendAdminFailure`'s method/route-derived copy; `"operation"` is the
   *  operation-only `adminFailureResponse` body the presentation PATCH writes. */
  failureCopy?: "route" | "operation";
  /** Opt-in (w4-routes K): run the workspace refusal INSIDE `authenticate`, after the credential-kind
   *  gate and a deferred missing session, instead of ahead of them — the hand-written order of routes
   *  that called `rejectUnlessSessionCredential` / checked `res.locals.principal` before
   *  `rejectForeignWorkspace` (credential-copy, widget preview). With
   *  {@link AdminJsonRouteMountOptions.deferMissingPrincipal}, a missing session skips the workspace
   *  check and reaches the spec, which must answer its own refusal first (preview's 401). The principal
   *  read still follows the workspace check, as credential-copy's `admitted` did. Refused at
   *  registration on a `requireSameOrigin` spec: http-kit's same-origin gate sits between the workspace
   *  and authenticate ports, so moving the workspace check would silently reorder it too. */
  authenticateBeforeWorkspace?: boolean;
  /** Opt-in (w4-routes K): the route's own legacy workspace refusal instead of the injected
   *  host default. A reply without `body` is `res.sendStatus(status)`
   *  (Express's status text as `text/plain`, site-backups); with `body`, `res.status(status).json(body)`
   *  (the `{ code: "NOT_FOUND", message }` routes). Given the mounted and the requested workspace ids. */
  workspaceRefusal?: (args: AdminWorkspaceRefusalArgs) => AdminWorkspaceRefusalReply;
  /** Opt-in (w4-routes P): a check answered FIRST — in the workspace port, ahead of the workspace 404,
   *  the credential-kind gate and `authenticateBeforeWorkspace`'s order — for a hand-written route that
   *  refused before any of them (the admin-surface writes' own cross-origin 403). It sees only the
   *  request headers it declares (added to the spec's `readHeaders`, so the spec's `raw.headers` also
   *  carries them); a returned reply is written as-is, `undefined` admits the request. */
  preflight?: AdminMountPreflight;
  /** Opt-in: the host's own body-cap 413 for a spec with `maxBodyBytes` (http-kit's `payloadTooLarge` port),
   *  instead of the kit's core envelope. The cap still answers before the workspace 404, as a hand-written
   *  `rejectOversizedJsonBody` middleware did. */
  payloadTooLarge?: (args: { res: H["response"]; maxBytes: number }) => void;
  /** Opt-in: body parsers registered between the path and the handler of THIS route only (http-kit's
   *  `bodyParsers`), as a hand-written route mounted its own `express.urlencoded`. A mount option, not a port. */
  bodyParsers?: readonly H["bodyParser"][];
  /** Opt-in: writes every `RouteRefusalError` (the workspace 404, the authorize 403, a spec's own refusal) instead of the
   *  flat JSON envelope — for a route whose hand-written version answered `text/plain`. */
  refusalWriter?: (args: { res: H["response"]; error: RouteRefusalError }) => void;
  /** Opt-in: writes an unexpected failure instead of `sendAdminFailure`/`adminFailureResponse`'s JSON — the host owns
   *  the incident report and the copy (a `text/plain` 500). Refusals never reach it. */
  failureWriter?: (args: { res: H["response"]; error: unknown }) => void;
  /** Opt-in: a host check answered in the workspace port RIGHT AFTER the foreign-workspace 404 and before
   *  the principal read, authorization and the handler — for a route whose hand-written version refused on a
   *  deployment gate (sites settings: "Local sites management is disabled.") after the workspace check but
   *  before the session. `preflight` runs before the 404 (wrong order here) and `deferMissingPrincipal`
   *  changes the missing-session answer. A returned reply is written as-is; `undefined` admits the request. */
  afterWorkspace?: (args: { deps: AdminJsonRoutePortDeps }) => { status: number; body: unknown } | undefined;
  /** Opt-in: two unexpected-failure copies by phase — `beforeAuthorize` until the spec's `authorize` has
   *  allowed THIS request (a missing session, an authorizer that crashed), `afterAuthorize` once it has
   *  (sites settings read "Could not read…" vs save "Could not save…"). `failureFor` still wins per error;
   *  `failure` is the fallback for a mount that gives neither. The phase is tracked per request. */
  failureByPhase?: { beforeAuthorize: H["failure"]; afterAuthorize: H["failure"] };
}


/** What a {@link AdminMountPreflight.check} is given: its declared headers (lower-cased keys, an absent
 *  header has no key) and the mount's port deps. */
export interface AdminPreflightArgs { headers: Readonly<Record<string, string>>; deps: AdminJsonRoutePortDeps }

/** A mount-level check evaluated before every other admin gate ({@link AdminJsonRouteMountOptions.preflight}). */
export interface AdminMountPreflight {
  /** The only request headers the check reads (readHeaders-style). */
  readonly readHeaders: readonly string[];
  readonly check: (args: AdminPreflightArgs) => { status: number; body: unknown } | undefined;
}


/** What a {@link AdminJsonRouteMountOptions.workspaceRefusal} override is given. */
export interface AdminWorkspaceRefusalArgs { workspaceId: string; requested: string }

/** A legacy workspace refusal: no `body` is `sendStatus`'s text reply, a `body` is written as JSON. */
export interface AdminWorkspaceRefusalReply { status: number; body?: unknown }


/** The denied decision a {@link AdminJsonRouteMountOptions.forbidden} override answers. */
export interface AdminForbiddenArgs { principalId: string; permission: string; entityType?: string; entityId?: string; reason: string }


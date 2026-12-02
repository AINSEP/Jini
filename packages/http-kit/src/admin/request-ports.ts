import type { AuthorizeFn } from '@jini-ai/core/contracts/events';
import type { JsonRouteAuthorizeScope, RouteInputContext } from '@jini-ai/core/contracts/server';
import type { AdminHostTypes, AdminJsonRouteMountOptions, AdminRoutePorts, AdminRequestHostPorts, AdminJsonRoutePortDeps, AdminMountPreflight, AdminWorkspaceRefusalReply, AdminRouteAuthorization, AdminReporter } from './request-port-types.js';
export type * from './request-port-types.js';

/** Per-request "authorize already allowed" marks behind {@link AdminJsonRouteMountOptions.failureByPhase}.
 *  Keyed on the request's `res` and its own principal copy — never held on the mount, so one request's phase
 *  cannot leak into another's. */
interface AuthorizationPhaseTracker<H extends AdminHostTypes> {
  begin: (args: { res: H["response"]; principal: H["principal"] }) => void;
  markAuthorized: (args: { context: H["principal"] | undefined }) => void;
  authorized: (args: { res: H["response"] }) => boolean;
}

/** @complexity O(1) per call; one WeakMap entry per in-flight request. */
function createAuthorizationPhaseTracker<H extends AdminHostTypes>(_required = {}, _optional = {}): AuthorizationPhaseTracker<H> {
  const marks = new WeakMap<object, { authorized: boolean }>();
  return {
    begin: ({ res, principal }) => { const mark = { authorized: false }; marks.set(res, mark); marks.set(principal, mark); },
    markAuthorized: ({ context }) => { const mark = context && marks.get(context); if (mark) mark.authorized = true; },
    authorized: ({ res }) => marks.get(res)?.authorized ?? false,
  };
}

/** Runs the mount's preflight on its declared headers; a reply is thrown as a refusal `onError` writes as-is.
 * @complexity O(h) in the declared header count. */
function runPreflight<H extends AdminHostTypes>(
  { raw, deps, preflight, host }: { host: AdminRequestHostPorts<H>; raw: RouteInputContext; deps: AdminJsonRoutePortDeps; preflight: AdminMountPreflight },
  _optional: Record<string, never> = {},
): void {
  const headers: Record<string, string> = {};
  for (const name of preflight.readHeaders) {
    const key = name.toLowerCase();
    const value = raw.headers?.[key];
    if (value !== undefined) headers[key] = value;
  }
  const reply = preflight.check({ headers, deps });
  if (reply) throw host.refusal({ reply });
}

/** Thrown by the workspace check when the mount overrides the refusal; written by `onError` as-is. */
class AdminWorkspaceRefusal extends Error {
  constructor(readonly reply: AdminWorkspaceRefusalReply) { super("workspace was not found"); }
}

/** Compare the host's requested workspace with the mounted ID, preserving the `?? ""` fallback.
 *  The mount's legacy refusal overrides the host's default reply.
 * @complexity O(1). */
function refuseForeignWorkspace<H extends AdminHostTypes>(
  { raw, deps, options, host }: { host: AdminRequestHostPorts<H>; raw: RouteInputContext; deps: AdminJsonRoutePortDeps; options: AdminJsonRouteMountOptions<H> },
  _optional: Record<string, never> = {},
): void {
  const requested = String(host.requestedWorkspaceId({ raw }) ?? "");
  if (requested === deps.workspaceId) return;
  if (options.workspaceRefusal) throw new AdminWorkspaceRefusal(options.workspaceRefusal({ workspaceId: deps.workspaceId, requested }));
  throw host.refusal({ reply: host.defaultWorkspaceRefusal({ workspaceId: deps.workspaceId, requested }) });
}

/** The mode one permission is answered by: its override, else the mount default (`"guarded"`).
 * @complexity O(1). */
function authorizationFor<H extends AdminHostTypes>({ options, permission }: { options: AdminJsonRouteMountOptions<H>; permission: string }, _optional: Record<string, never> = {}): AdminRouteAuthorization {
  const overrides = options.authorizationByPermission;
  const override = overrides && Object.hasOwn(overrides, permission) ? overrides[permission] : undefined;
  return override ?? options.authorization ?? "guarded";
}

/** Whether any check on this mount may answer from a publishing grant, so `authenticate` must read it.
 * @complexity O(k) in the override count. */
function mountMayUseGrant<H extends AdminHostTypes>({ options }: { options: AdminJsonRouteMountOptions<H> }, _optional: Record<string, never> = {}): boolean {
  if (options.authorization !== "direct") return true;
  return Object.values(options.authorizationByPermission ?? {}).includes("guarded");
}

type AdminPorts<H extends AdminHostTypes> = AdminRoutePorts<H>;

/** The host `authorize` port. A by-id route names its entity (`entityId`), as the hand-written routes
 * passed it to `deps.authorize`; an id-free route (list, import) sends no `entityId` key, and a
 * type-free check (users list-roles) no `entityType` key — the hand-written calls pinned exactly that.
 * @complexity O(1) plus the injected authorizer.
 */
async function authorizeWithPorts<H extends AdminHostTypes>(
  { args, scope, options, grants, host }: { grants: WeakMap<H["principal"], AuthorizeFn>; host: AdminRequestHostPorts<H>; args: Parameters<NonNullable<AdminPorts<H>["authorize"]>>[0]; scope: JsonRouteAuthorizeScope; options: AdminJsonRouteMountOptions<H> },
  _optional: Record<string, never> = {},
): Promise<void> {
  const { context, deps, permission } = args;
  // Read off the args object (not destructured with a type) so this compiles whether the adapter's
  // `entityType` is required or optional; the key is forwarded only when the spec named one.
  const entityType: string | undefined = args.entityType;
  if (!context) throw host.missingPrincipal({});
  // Per permission: a `"direct"` check never consults the grant even when another check on
  // this mount does (Menus update-tree asks one of each).
  const grant = authorizationFor<H>({ options, permission }) === "guarded" ? grants.get(context) : undefined;
  const authorize = grant ?? deps.authorize;
  const entity = { ...(entityType === undefined ? {} : { entityType }), ...(scope.entityId === undefined ? {} : { entityId: scope.entityId }) };
  const result = await authorize({ principalId: context.id, permission, workspaceId: deps.workspaceId, ...entity });
  if (result.allowed) return;
  if (options.forbidden) throw host.refusal({ reply: options.forbidden({ principalId: context.id, permission, ...entity, reason: result.reason }) });
  // The host supplies its authorized, caller-safe denial vocabulary.
  throw host.refusal({ reply: host.forbidden({ principalId: context.id, permission, ...entity, reason: result.reason }) });
}

/** Per-error copy takes precedence over the authorize phase and the mount default. */
function failureOptionsFor<H extends AdminHostTypes>({ options, authorized, error }: { options: AdminJsonRouteMountOptions<H>; authorized: boolean; error: unknown }, _optional = {}): H["failure"] | undefined {
  const byPhase = options.failureByPhase && (authorized ? options.failureByPhase.afterAuthorize : options.failureByPhase.beforeAuthorize);
  return options.failureFor?.(error) ?? byPhase ?? options.failure;
}

/** An unexpected failure: the per-error options if `failureFor` claims it, else the mount's; written
 * with `sendAdminFailure`'s route-derived copy, or — `failureCopy: "operation"` — exactly as the
 * presentation PATCH writes `adminFailureResponse` (operation-only copy, the request's tracker).
 * @complexity The shared failure lifecycle.
 */
function writeAdminFailure<H extends AdminHostTypes>({ res, error, options, authorized, reporter, host }: { res: H['response']; error: unknown; options: AdminJsonRouteMountOptions<H>; authorized: boolean; reporter?: AdminReporter; host: AdminRequestHostPorts<H> }, _optional = {}): void {
  const failure = failureOptionsFor<H>({ options, authorized, error });
  const write = options.failureCopy === 'operation' ? host.operationFailure : host.sendFailure;
  write({ res, error, ...(reporter ? { reporter } : {}) }, failure);
}

/** `forwardUncaughtErrors`: a failure `failureFor` claims is written as usual; anything else is rethrown so the
 * mount's `asyncRoute` forwards it to `next(error)`. `failureFor` runs once (it may consume the error, as the
 * folder picker's set does), and its answer is reused for the write.
 * @throws The original error, when unclaimed.
 * @complexity O(1).
 */
function forwardUnlessClaimed<H extends AdminHostTypes>({ res, error, options, reporter, host }: { host: AdminRequestHostPorts<H>; res: H["response"]; error: unknown; options: AdminJsonRouteMountOptions<H>; reporter?: AdminReporter }, _optional: Record<string, never> = {}): void {
  const claimed = options.failureFor?.(error);
  if (!claimed) throw error;
  writeAdminFailure<H>({ host, res, error, options: { ...options, failureFor: () => claimed }, authorized: true, ...(reporter ? { reporter } : {}) });
}

// A publishing credential authorizes from its grant's closed capability set, never from RBAC.
// The authorize port has no response, so authenticate keys the decision on that request's own
// principal copy. Neither grants nor phase markers may be shared between request contexts.
/** A mounted policy owns request-local grant and phase state. Every response operation is a host port. */
class AdminRequestPolicy<H extends AdminHostTypes> {
  private readonly grants = new WeakMap<H['principal'], AuthorizeFn>();
  private readonly phase: AuthorizationPhaseTracker<H> | undefined;
  constructor(private readonly required: { host: AdminRequestHostPorts<H>; options: AdminJsonRouteMountOptions<H> & { workspaceScoped?: boolean; requireSameOrigin?: boolean } }, private readonly optional: { reporter?: AdminReporter } = {}) {
    validateMountOptions<H>({ options: required.options });
    // Only a mount that asked for phased copy tracks anything; other mounts allocate no phase state.
    this.phase = required.options.failureByPhase ? createAuthorizationPhaseTracker<H>({}) : undefined;
  }

  workspace = ({ raw, deps }: Parameters<AdminRoutePorts<H>['workspace']>[0], _optional = {}): void => {
    const { options, host } = this.required;
    // The mount's first refusal precedes the workspace 404 and every later gate.
    if (options.preflight) runPreflight<H>({ raw, deps, preflight: options.preflight, host });
    if (options.workspaceScoped !== false && !options.authenticateBeforeWorkspace) refuseForeignWorkspace<H>({ raw, deps, options, host });
    // Host deployment gates follow the workspace refusal and precede the principal read.
    const reply = options.afterWorkspace?.({ deps });
    if (reply) throw host.refusal({ reply });
  };

  authenticate = ({ raw, res, deps }: Parameters<AdminRoutePorts<H>['authenticate']>[0], _optional = {}): H['principal'] | undefined => {
    const { options, host } = this.required;
    // Deferral preserves body validation before a missing session; authorize still fails closed.
    if (options.deferMissingPrincipal && !host.hasPrincipal({ res })) return undefined;
    if (options.sessionCredentialOnly) host.requireSession({ res, gate: options.sessionCredentialOnly });
    if (options.authenticateBeforeWorkspace && options.workspaceScoped !== false) refuseForeignWorkspace<H>({ raw, deps, options, host });
    // One copy per request: request facts and grant authorization can never cross requests.
    const principal = { ...host.getPrincipal({ res }) };
    host.recordFacts({ principal, res });
    const grant = mountMayUseGrant<H>({ options }) ? host.grantAuthorize({ res }) : undefined;
    if (grant) this.grants.set(principal, grant);
    this.phase?.begin({ res, principal });
    return principal;
  };

  authorize = async (args: Parameters<AdminRoutePorts<H>['authorize']>[0], scope: JsonRouteAuthorizeScope = {}): Promise<void> => {
    await authorizeWithPorts<H>({ args, scope, options: this.required.options, host: this.required.host, grants: this.grants });
    this.phase?.markAuthorized({ context: args.context });
  };

  onError = ({ res, error }: Parameters<AdminRoutePorts<H>['onError']>[0], _optional = {}): void => {
    const { options, host } = this.required;
    const refusal = host.refusalFor({ error });
    if (refusal) { (options.refusalWriter ?? host.writeRefusal)({ res, error: refusal }); return; }
    if (error instanceof AdminWorkspaceRefusal) { host.writeWorkspaceRefusal({ res, reply: error.reply }); return; }
    if (options.failureWriter) { options.failureWriter({ res, error }); return; }
    const failure = { res, error, options, host, ...this.optional };
    if (options.forwardUncaughtErrors) { forwardUnlessClaimed<H>(failure); return; }
    writeAdminFailure<H>({ ...failure, authorized: this.phase?.authorized({ res }) ?? false });
  };

  ports(_required = {}, _optional = {}): AdminRoutePorts<H> {
    const { options, host } = this.required;
    return { workspace: this.workspace, authenticate: this.authenticate, authorize: this.authorize, onError: this.onError,
      onReturnedError: host.writeReturnedFailure, requestFacts: host.requestFacts,
      ...(options.payloadTooLarge ? { payloadTooLarge: options.payloadTooLarge } : {}),
    };
  }
}

/** Refuse combinations that would silently reorder the host's authentication and origin checks. */
function validateMountOptions<H extends AdminHostTypes>({ options }: { options: AdminJsonRouteMountOptions<H> & { requireSameOrigin?: boolean } }, _optional = {}): void {
  if (options.deferMissingPrincipal && options.sessionCredentialOnly) {
    throw new Error('admin route ports: deferMissingPrincipal cannot be combined with sessionCredentialOnly — the credential gate must run before parse');
  }
  if (options.authenticateBeforeWorkspace && options.requireSameOrigin) {
    throw new Error('an admin mount cannot set authenticateBeforeWorkspace on a same-origin spec: it would move the same-origin gate ahead of the workspace check too');
  }
}

/** Build the admin ports through injected host services. The workspace and authorize ports read only
 * AdminJsonRoutePortDeps; route services are never resolved through a global dependency bag.
 * @throws At registration for deferMissingPrincipal + sessionCredentialOnly: deferring a missing
 * principal would skip the credential gate, which must run before parse.
 * @throws At registration for authenticateBeforeWorkspace + requireSameOrigin: moving the workspace
 * check would also reorder the same-origin gate, changing the host's admission contract.
 * @complexity O(1) per request beyond the injected authorizer and failure lifecycle.
 * A default workspace mount reuses its ports; customized mounts get isolated state.
 */
export function bindAdminRequestPorts<H extends AdminHostTypes>({ host }: { host: AdminRequestHostPorts<H> }, _optional = {}) {
  const createAdminJsonRoutePorts = (required: AdminJsonRouteMountOptions<H> & { workspaceScoped?: boolean; requireSameOrigin?: boolean } = {}, optional: { reporter?: AdminReporter } = {}): AdminRoutePorts<H> =>
    new AdminRequestPolicy<H>({ host, options: required }, optional).ports({});
  const adminJsonRoutePorts = createAdminJsonRoutePorts({});
  return { createAdminJsonRoutePorts, adminJsonRoutePorts,
    adminPortsFor: ({ path, options, requireSameOrigin }: { path: string; options: AdminJsonRouteMountOptions<H>; requireSameOrigin?: boolean }, optional: { reporter?: AdminReporter } = {}): AdminRoutePorts<H> => {
      // The host owns route syntax and decides which paths need the workspace guard.
      const workspaceScoped = host.isWorkspaceScoped({ path });
      const customized = Object.values(options).some(value => value !== undefined);
      return optional.reporter || customized || !workspaceScoped ? createAdminJsonRoutePorts({ ...options, workspaceScoped, ...(requireSameOrigin === undefined ? {} : { requireSameOrigin }) }, optional) : adminJsonRoutePorts;
    },
  };
}

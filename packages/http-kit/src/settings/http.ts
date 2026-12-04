import type { Request, Response } from "express";
import {
  AliasDepthExceededError, DefinitionInvalidError, DefinitionNotFoundError, DefinitionTombstonedError,
  ForbiddenError, PrincipalNotFoundError, RenameRetypeConflictError, ScopeNotAllowedError,
  SecretNotSupportedError, ValueValidationFailedError, type SettingScope,
  resolveTargetWorkspaceId, resolveUserLayerReadTarget, settingsWritePermission,
} from "@jini-ai/core/settings";
import { observed } from "@jini-ai/core/errors/idioms";
import type { JsonValue } from "@jini-ai/core/primitives";
import type { SettingsHttpRequired, SettingsHttpOptions } from "./contracts.js";
import type { SettingsErrorMapping } from "./shared.js";
import { openSettingsChangeStream } from "./stream.js";
import { failRequest, readValueMutation, resolvePrincipal, SETTING_SCOPES, unauthenticated, VALUE_MUTATION_REQUIRED,
  type ValueMutationOperation } from "./http-request.js";

const VALUE_ERRORS: readonly SettingsErrorMapping[] = [
  { matches: (e) => e instanceof PrincipalNotFoundError, status: 404, code: "PRINCIPAL_NOT_FOUND", message: "The selected account could not be found." },
  { matches: (e) => e instanceof DefinitionNotFoundError, status: 404, code: "DEFINITION_NOT_FOUND", message: "The requested setting could not be found." },
  { matches: (e) => e instanceof DefinitionTombstonedError, status: 409, code: "DEFINITION_TOMBSTONED", message: "This setting has been retired." },
  { matches: (e) => e instanceof ScopeNotAllowedError, status: 400, code: "SCOPE_NOT_ALLOWED", message: "Choose a scope supported by this setting." },
  { matches: (e) => e instanceof ValueValidationFailedError, status: 400, code: "VALUE_VALIDATION_FAILED", message: "Enter a valid value for this setting." },
  { matches: (e) => e instanceof ForbiddenError, status: 403, code: "FORBIDDEN", message: "You do not have permission to change this setting." },
];
const DEFINITION_ERRORS: readonly SettingsErrorMapping[] = [
  { matches: (e) => e instanceof SecretNotSupportedError, status: 400, code: "SECRET_NOT_SUPPORTED", message: "Store the credential through the site's credential settings." },
  { matches: (e) => e instanceof DefinitionInvalidError, status: 400, code: "DEFINITION_INVALID", message: "Correct the setting definition and try again." },
  { matches: (e) => e instanceof RenameRetypeConflictError, status: 409, code: "RENAME_RETYPE_CONFLICT", message: "Reload the setting before changing its name or type." },
  { matches: (e) => e instanceof AliasDepthExceededError, status: 409, code: "ALIAS_DEPTH_EXCEEDED", message: "Shorten the setting's alias chain and try again." },
  { matches: (e) => e instanceof DefinitionTombstonedError, status: 409, code: "DEFINITION_TOMBSTONED", message: "This setting has been retired." },
  { matches: (e) => e instanceof ForbiddenError, status: 403, code: "FORBIDDEN", message: "You do not have permission to change this setting." },
];
const RESET_ERRORS = VALUE_ERRORS.filter((m) => m.code === "FORBIDDEN");
function validation(res: Response, error: string): void {
  res.status(400).json({ error, code: "VALIDATION_ERROR" });
}
function denied(res: Response, principalId: string, permission: string, reason: string): void {
  res.status(403).json({ error: `principal '${principalId}' is not authorized for '${permission}' (${reason})`,
    code: "FORBIDDEN", details: { permission, reason } });
}
function bodyOf(req: Request): Record<string, unknown> {
  return req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
}

type Handler = (req: Request, res: Response, principalId: string) => Promise<void>;
interface RouteKit {
  readonly required: SettingsHttpRequired;
  readonly optional: SettingsHttpOptions;
  readonly state: { disposed: boolean; readonly streams: Set<() => void> };
  wrap(handler: Handler, mappings?: readonly SettingsErrorMapping[]): (req: Request, res: Response) => Promise<void>;
  check(res: Response, principalId: string, permission: string, entityType: string): Promise<boolean>;
  readTarget(res: Response, principalId: string, requestedPrincipalId: string | undefined):
    ReturnType<typeof resolveUserLayerReadTarget>;
}

async function requestPrincipal(
  { required, req, res }: { required: SettingsHttpRequired; req: Request; res: Response },
  optional: SettingsHttpOptions = {},
): Promise<{ id: string } | null> {
  try {
    const principal = await resolvePrincipal(required, { request: req, response: res });
    if (!principal) unauthenticated(res);
    return principal;
  } catch (error) {
    failRequest({ response: res, error, mappings: [], unavailable: true }, optional);
    return null;
  }
}

/** Shared request plumbing: disposal/workspace/auth gate, permission check, and user-layer read target. */
function createRouteKit(required: SettingsHttpRequired, optional: SettingsHttpOptions): RouteKit {
  const { workspaceId, routes, permissions } = required;
  const state = { disposed: false, streams: new Set<() => void>() };
  const wrap: RouteKit["wrap"] = (handler, mappings = []) => async (req, res) => {
    if (state.disposed) { res.status(503).json({ error: "settings routes are disposed", code: "UNAVAILABLE" }); return; }
    if (String(req.params[routes.workspaceParam] ?? "") !== workspaceId) {
      res.status(404).json({ error: "workspace was not found" }); return;
    }
    const principal = await requestPrincipal({ required, req, res }, optional);
    if (!principal) return;
    try {
      await handler(req, res, principal.id);
    } catch (error) {
      failRequest({ response: res, error, mappings }, optional);
    }
  };
  const check: RouteKit["check"] = async (res, principalId, permission, entityType) => {
    const result = await required.authorize({ principalId, permission, workspaceId, entityType });
    if (!result.allowed) denied(res, principalId, permission, result.reason);
    return result.allowed;
  };
  const readTarget: RouteKit["readTarget"] = async (res, principalId, requestedPrincipalId) => {
    const result = await resolveUserLayerReadTarget({ deps: { workspaceId, authorize: required.authorize, permission: permissions.readOtherUser },
      input: { callerPrincipalId: principalId, requestedPrincipalId } });
    if (!result.allowed) res.status(403).json({
      error: `principal '${principalId}' is not authorized to read another principal's user-layer value (${result.reason})`,
      code: "FORBIDDEN", details: { permission: permissions.readOtherUser, reason: result.reason },
    });
    return result;
  };
  return { required, optional, state, wrap, check, readTarget };
}

function registerReadRoutes(kit: RouteKit): void {
  const { required: { app, workspaceId, service, routes, permissions }, wrap, check, readTarget } = kit;
  app.get(routes.definitions, wrap(async (_req, res, principalId) => {
    if (!await check(res, principalId, permissions.readDefinitions, "setting-definition")) return;
    const definitions = await service.listDefinitions({ workspaceId });
    const data = definitions.map(({ namespace, key, ownerKind, scopes, status, version }) => ({ namespace, key, ownerKind, scopes, status, version }))
      .sort((a, b) => a.namespace.localeCompare(b.namespace) || a.key.localeCompare(b.key));
    res.json({ data });
  }));
  app.get(routes.effective, wrap(async (req, res, principalId) => {
    if (!await check(res, principalId, permissions.read, "setting-value")) return;
    const namespace = String(req.query.namespace ?? "");
    if (!namespace) { validation(res, "'namespace' query param is required"); return; }
    const target = await readTarget(res, principalId, req.query.principalId ? String(req.query.principalId) : principalId);
    if (!target.allowed) return;
    res.json({ data: await service.effective({ namespace, workspaceId, principalId: target.principalId }) });
  }));
  app.get(routes.raw, wrap(async (req, res, principalId) => {
    if (!await check(res, principalId, permissions.readRaw, "setting-value")) return;
    const namespace = String(req.query.namespace ?? "");
    const key = String(req.query.key ?? "");
    if (!namespace || !key) { validation(res, "'namespace' and 'key' query params are required"); return; }
    const target = await readTarget(res, principalId, req.query.principalId ? String(req.query.principalId) : undefined);
    if (!target.allowed) return;
    const result = await service.raw({ namespace, key, workspaceId, principalId: target.principalId });
    if (!result) { res.status(404).json({ error: `definition '${namespace}.${key}' was not found`, code: "DEFINITION_NOT_FOUND" }); return; }
    res.json(result);
  }));
}

function registerDefinitionWriteRoute(kit: RouteKit): void {
  const { required: { app, workspaceId, service, routes, permissions }, wrap, check } = kit;
  app.post(routes.definitions, wrap(async (req, res, principalId) => {
    if (!await check(res, principalId, permissions.manageDefinitions, "setting-definition")) return;
    const items = bodyOf(req).definitions;
    if (!Array.isArray(items)) { validation(res, "'definitions' must be an array"); return; }
    const result = await service.definitions({ items, callerPrincipalId: principalId, authWorkspaceId: workspaceId });
    if ("unknownOp" in result) { validation(res, `unknown op '${result.unknownOp}'`); return; }
    res.json(result);
  }, DEFINITION_ERRORS));
}

function registerValueRoutes(kit: RouteKit): void {
  const { required: { app, workspaceId, service, routes, permissions }, wrap, check } = kit;
  const mutate = (operation: ValueMutationOperation): Handler => async (req, res, callerPrincipalId) => {
    const body = bodyOf(req);
    const fields = readValueMutation({ body, operation });
    if (!fields) { validation(res, VALUE_MUTATION_REQUIRED[operation]); return; }
    const { namespace, key, scope } = fields;
    const target = resolveTargetWorkspaceId({ workspaceId, input: { bodyWorkspaceId: body.workspaceId, scope } });
    if (!target.ok) { validation(res, target.error); return; }
    const principalId = body.principalId ? String(body.principalId) : undefined;
    const permission = settingsWritePermission({ permissions, scope, callerPrincipalId, targetPrincipalId: principalId });
    if (!await check(res, callerPrincipalId, permission, "setting-value")) return;
    const input = { namespace, key, scope, workspaceId: target.workspaceId, principalId, callerPrincipalId, authWorkspaceId: workspaceId };
    const result = operation === "set" ? await service.set({ ...input, value: body.valueJson as JsonValue }) : await service.clear(input);
    res.json({ key: `${namespace}.${key}`, scope, value: "value" in result ? result.value : null, revisionSeq: result.revisionSeq });
  };
  app.put(routes.value, wrap(mutate("set"), VALUE_ERRORS));
  app.delete(routes.value, wrap(mutate("clear"), VALUE_ERRORS.filter((m) => m.code !== "VALUE_VALIDATION_FAILED")));
  app.post(routes.reset, wrap(async (req, res, callerPrincipalId) => {
    const body = bodyOf(req);
    const namespace = String(body.namespace ?? "");
    const scope = body.scope as SettingScope;
    if (!namespace || !SETTING_SCOPES.includes(scope)) { validation(res, "namespace and scope (global|workspace|user) are required"); return; }
    const target = resolveTargetWorkspaceId({ workspaceId, input: { bodyWorkspaceId: body.workspaceId, scope } });
    if (!target.ok) { validation(res, target.error); return; }
    if (!await check(res, callerPrincipalId, permissions.reset[scope], "setting-namespace")) return;
    const result = await service.reset({ namespace, scope, workspaceId: target.workspaceId, callerPrincipalId, authWorkspaceId: workspaceId });
    res.json({ namespace, ...result });
  }, RESET_ERRORS));
}

function registerEventsRoute(kit: RouteKit): void {
  const { required, optional, state, wrap, check } = kit;
  const { app, workspaceId, routes, permissions } = required;
  app.get(routes.events, wrap(async (req, res, principalId) => {
    if (!await check(res, principalId, permissions.read, "setting-value")) return;
    const close = await openSettingsChangeStream({ request: req, response: res, workspaceId, principalId,
      changeFeed: required.changeFeed, authorize: required.authorize, permission: permissions.read, scheduler: required.scheduler,
      onClose: ({ close }) => { state.streams.delete(close); }, isDisposed: () => state.disposed }, optional);
    if (state.disposed) {
      close();
      return;
    }
    if (!res.destroyed && !res.writableEnded) state.streams.add(close);
  }));
}

/** Mount all eight endpoints. The returned disposer closes active feeds and cancels their schedules.
 * Injected policy and services preserve the settings HTTP response envelopes.
 * O(1) mounting; read/mutation work is delegated. Feed resources are bounded per connection.
 * @example registerSettingsRoutes({ app, workspaceId, ready, service, changeFeed, principalResolver, authorize, scheduler, routes, permissions });
 */
export function registerSettingsRoutes(required: SettingsHttpRequired, optional: SettingsHttpOptions = {}): { dispose(): void } {
  // An eligible request owns the readiness failure even if readiness rejects before its arrival.
  observed({ promise: required.ready });
  const kit = createRouteKit(required, optional);
  registerReadRoutes(kit);
  registerDefinitionWriteRoute(kit);
  registerValueRoutes(kit);
  registerEventsRoute(kit);
  return {
    dispose: () => {
      kit.state.disposed = true;
      for (const close of kit.state.streams) close();
      kit.state.streams.clear();
    },
  };
}

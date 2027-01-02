import { tryRecordFailureReference, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { SettingsErrorMapping as SettingsErrorRung } from "@jini-ai/core/contracts/site/http-kit-settings";
export type { SettingsErrorRung };
import { ClientFacingError, ok, type JsonRouteAuthorize, type RouteInputContext } from "@jini-ai/core/contracts/server";
import { rejectClientFacing } from "../../../core/client-facing-refusal.js";
import type { SettingsErrorMapping } from "@jini-ai/core/contracts/site/http-kit-settings";
import { createConsoleLogger } from "@jini-ai/core/primitives";
import { rejectRoute, RouteRefusalError } from "@jini-ai/core/errors/route-refusal";
import {
  SETTINGS_HTTP_ERRORS, SETTINGS_UNAVAILABLE_MESSAGE, resolveTargetWorkspaceId, settingsWriteFenceRefusal,
  type SettingScope, type SettingsRepoPort, type SettingsWriteFence, type UserLayerReadTarget,
} from "@jini-ai/core/settings";

export type { SettingsWriteFence };

/**
 * @file Shared guards and error mapping for the `settings` admin route specs.
 *
 * Every settings route used to mount through one host helper that awaited the settings ledger's
 * readiness, read the session, fenced protected namespaces and mapped each route's own domain
 * error classes onto `{ error, code }`. The specs keep that order here (readiness → principal →
 * fence → route body), turn each route's `catch` ladder into a mapping table, and leave the
 * unmapped failure to the host's error port (its redacted 500).
 *
 * Field validation stays inside `handle`, not `parse`: reads authorize before they validate, and
 * writes run the protected-namespace fence before validating — `parse` would answer 400 first.
 */

/** The principal fields these routes read: only the id (the caller / actor). */
export interface SettingsRoutePrincipal { id: string }

/** What `parse` hands every settings route: the raw query and body, validated in `handle`. */
export interface SettingsRouteInput { query: Record<string, unknown>; body: unknown }

/** Pass the query and body through unchanged; see the file header for why no field is checked here.
 * @complexity O(1). */
export function settingsRouteInput(raw: RouteInputContext, _optional: Record<string, never> = {}) {
  return ok({ value: { query: raw.query, body: raw.body } as SettingsRouteInput });
}

/** Common matchers; routes retain their own first-match order. */
export const PRINCIPAL_NOT_FOUND: SettingsErrorMapping = SETTINGS_HTTP_ERRORS.principalNotFound;
export const DEFINITION_NOT_FOUND: SettingsErrorMapping = SETTINGS_HTTP_ERRORS.definitionNotFound;
export const DEFINITION_TOMBSTONED: SettingsErrorMapping = SETTINGS_HTTP_ERRORS.definitionTombstoned;
export const SCOPE_NOT_ALLOWED: SettingsErrorMapping = SETTINGS_HTTP_ERRORS.scopeNotAllowed;
export const FORBIDDEN: SettingsErrorMapping = SETTINGS_HTTP_ERRORS.forbidden;

/** The three scopes a setting value lives in. */
export const SETTING_SCOPES: readonly SettingScope[] = ["global", "workspace", "user"];

/** Set and clear required fields, off an untyped body: `namespace`, `key`, and a `SETTING_SCOPES`
 *  member. `null` means the body failed that check.
 *  @complexity O(1). */
export function parseSettingAddress({ rawBody }: { rawBody: unknown }, _options: Record<string, never> = {}): {
  namespace: string; key: string; scope: SettingScope; bodyWorkspaceId: unknown; principalId: string | undefined;
} | null {
  const body = (rawBody ?? {}) as Record<string, unknown>;
  const namespace = String(body.namespace ?? "");
  const key = String(body.key ?? "");
  const scope = body.scope as SettingScope;
  if (!namespace || !key || !SETTING_SCOPES.includes(scope)) {
    return null;
  }
  return { namespace, key, scope, bodyWorkspaceId: body.workspaceId, principalId: body.principalId ? String(body.principalId) : undefined };
}

/** Reject foreign workspace writes before authorization; absent non-global targets use the route workspace.
 * The ambient authWorkspaceId still goes separately to the write service's inner check. */
export function settingsWriteWorkspace(required: {
  workspaceId: string; bodyWorkspaceId: unknown; scope: SettingScope;
}): string | undefined {
  const { workspaceId, bodyWorkspaceId, scope } = required;
  const target = resolveTargetWorkspaceId({ workspaceId, input: { bodyWorkspaceId, scope } });
  if (!target.ok) rejectRoute({ status: 400, error: target.error, code: "VALIDATION_ERROR" });
  return target.workspaceId;
}

/** The deps every settings route reads: its workspace and the ledger's readiness promise. */
export interface SettingsRouteBaseDeps {
  workspaceId: string;
  /** Awaited before anything else touches the ledger; a rejection answers 503 and is recorded. */
  settingsReady: PromiseLike<unknown>;
}

/** The extra deps a write route reads: the ledger to resolve aliases through and the fence policy. */
export interface SettingsWriteRouteBaseDeps extends SettingsRouteBaseDeps {
  settingsRepo: SettingsRepoPort;
  writeFence: SettingsWriteFence;
}

/** Reads another principal's user layer only after a second, non-throwing grant check (host-bound). */
export type SettingsReadTargetFn = (required: { requestedPrincipalId: string | undefined; callerPrincipalId: string }) => Promise<UserLayerReadTarget>;

// Until the sentences were fixed in core, this answered with the error's own text:
/**
 * Refuses with the first matching rung's status/code and the error's own message (the body the
 * hand-written ladder wrote); anything unmapped is rethrown so the host answers its redacted 500.
 * @complexity O(n) in the mapping table length, a small fixed list per route.
 */

/**
 * Refuses with the first matching rung's status, code and fixed sentence; anything unmapped is
 * rethrown so the host answers its redacted 500. Every settings route's rung has a sentence, so an
 * error's own text never reaches a caller here; only a host's own rung without one passes it on.
 * @complexity O(n) in the mapping table length, a small fixed list per route.
 */
export function rejectSettingsError({ err, mappings }: { err: unknown; mappings: readonly SettingsErrorMapping[] }, _optional: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {}): never {
  const mapping = mappings.find((candidate) => candidate.matches(err));
  if (!mapping) throw err;
  rejectClientFacing({ status: mapping.status, refusal: new ClientFacingError({ apiError: { code: mapping.code, message: mapping.message ?? (err instanceof Error ? err.message : String(err)) } }) });
}

/** Answer the ledger's write-fence refusal, if the body reaches a fenced namespace. */
async function fenceProtectedWrite({ deps, body }: { deps: SettingsWriteRouteBaseDeps; body: unknown }, _optional: Record<string, never> = {}): Promise<void> {
  const refusal = await settingsWriteFenceRefusal({ body, repo: deps.settingsRepo, workspaceId: deps.workspaceId, writeFence: deps.writeFence });
  if (refusal) rejectRoute(refusal);
}

/** Settings that cannot start are a temporary outage, not a server bug: answer 503 and record the cause once. */
async function awaitSettingsReady({ settingsReady }: Pick<SettingsRouteBaseDeps, "settingsReady">, { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {}): Promise<void> {
  try { await settingsReady; }
  catch (error) {
    // Without a reporter this line is the only record of the cause.
    if (!reporter) createConsoleLogger({ prefix: "[@jini-ai/cms]" }).error({ message: "settings are not ready" }, { error });
    const requestId = tryRecordFailureReference({ error, step: "Prepare settings", operation: "settings-request" }, { reporter });
    throw new RouteRefusalError({ status: 503, body: {
      error: SETTINGS_UNAVAILABLE_MESSAGE, code: "UNAVAILABLE", ...(requestId === undefined ? {} : { requestId }),
    } });
  }
}

/** What a settings route body receives once readiness, the session and the fence have passed. */
interface SettingsRouteEntry { principal: SettingsRoutePrincipal; authorize: JsonRouteAuthorize }

/**
 * Runs one settings route body in the old order: readiness, then the principal (a missing session
 * is the host's fixed 500, before the fence), then the write fence, then the body; mapped domain
 * errors become refusals and everything else is rethrown. A mount without an authorizer is a
 * wiring bug, so it fails closed.
 *
 * Field parsing remains in each handler: reads authorize first, while writes validate both fields
 * and body workspace first. Domain services retain their non-bypassable inner authorization.
 * Unknown failures keep the host's fixed 500 envelope rather than disclosing exception messages.
 * @complexity O(1) plus readiness, the fence (writes only) and the route body.
 */
export async function runSettingsRoute<Output>(
  required: {
    deps: SettingsRouteBaseDeps | SettingsWriteRouteBaseDeps; context: SettingsRoutePrincipal | undefined;
    authorize: JsonRouteAuthorize | undefined; run: (entry: SettingsRouteEntry) => Promise<Output>;
  },
  optional: { write?: { body: unknown }; mappings?: readonly SettingsErrorMapping[]; reporter?: Pick<ErrorReporter, "record"> | undefined } = {},
): Promise<Output> {
  const { deps, context, authorize } = required;
  await awaitSettingsReady(deps, optional);
  try {
    if (!context) throw new Error("settings route has no authenticated principal");
    if (optional.write) await fenceProtectedWrite({ deps: deps as SettingsWriteRouteBaseDeps, body: optional.write.body });
    if (!authorize) throw new Error("settings route has no authorizer");
    return await required.run({ principal: context, authorize });
  } catch (err) {
    return rejectSettingsError({ err, mappings: optional.mappings ?? [] }, optional);
  }
}

/** Resolve the requested user layer and preserve the host's refusal details on denial. */
export async function resolveSettingsReadTarget(required: {
  deps: { resolveReadTarget: SettingsReadTargetFn; crossPrincipalReadPermission: string };
  principalId: string; requestedPrincipalId: string | undefined;
}): Promise<string | undefined> {
  const { deps, principalId, requestedPrincipalId } = required;
  const target = await deps.resolveReadTarget({ requestedPrincipalId, callerPrincipalId: principalId });
  if (!target.allowed) rejectCrossPrincipalRead({
    principalId, reason: target.reason, permission: deps.crossPrincipalReadPermission,
  });
  return target.principalId;
}

/**
 * The 403 a read answers when the caller may not see another principal's user layer.
 * @complexity O(1). */
export function rejectCrossPrincipalRead(
  { principalId, reason, permission }: { principalId: string; reason: string; permission: string },
  _optional: Record<string, never> = {},
): never {
  rejectRoute({
    status: 403,
    error: `principal '${principalId}' is not authorized to read another principal's user-layer value (${reason})`,
    code: "FORBIDDEN",
    details: { permission, reason },
  });
}

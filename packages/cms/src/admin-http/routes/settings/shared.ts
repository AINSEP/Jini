import { recordFailureCopy, type ErrorReporter } from "@jini-ai/core/errors/reporter";
import type { SettingsErrorMapping as SettingsErrorRung } from "@jini-ai/core/contracts/site/http-kit-settings";
export type { SettingsErrorRung };
import { ok, type JsonRouteAuthorize, type RouteInputContext } from "@jini-ai/core/contracts/server";
import type { SettingsErrorMapping } from "@jini-ai/core/contracts/site/http-kit-settings";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";
import {
  DefinitionNotFoundError, DefinitionTombstonedError, ForbiddenError, PrincipalNotFoundError, ScopeNotAllowedError,
  resolveTargetWorkspaceId, type SettingScope, type SettingsRepoPort, type UserLayerReadTarget,
} from "@jini-ai/core/settings";

import { touchesProtectedNamespaces } from "./protected-namespaces.js";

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
export const PRINCIPAL_NOT_FOUND: SettingsErrorMapping = { matches: (error) => error instanceof PrincipalNotFoundError, status: 404, code: "PRINCIPAL_NOT_FOUND" };
export const DEFINITION_NOT_FOUND: SettingsErrorMapping = { matches: (error) => error instanceof DefinitionNotFoundError, status: 404, code: "DEFINITION_NOT_FOUND" };
export const DEFINITION_TOMBSTONED: SettingsErrorMapping = { matches: (error) => error instanceof DefinitionTombstonedError, status: 409, code: "DEFINITION_TOMBSTONED" };
export const SCOPE_NOT_ALLOWED: SettingsErrorMapping = { matches: (error) => error instanceof ScopeNotAllowedError, status: 400, code: "SCOPE_NOT_ALLOWED" };
export const FORBIDDEN: SettingsErrorMapping = { matches: (error) => error instanceof ForbiddenError, status: 403, code: "FORBIDDEN" };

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
  /** Awaited before anything else touches the ledger; a rejection is the host's fixed 500. */
  settingsReady: PromiseLike<unknown>;
}

/**
 * Namespaces a generic write may not reach (host policy, injected): `protected` answers 403 (an
 * owner-only grant has its own endpoint); `codeOwned` answers 400 for a definition batch only (a
 * code-owned default must not be rewritten into an implicit enable).
 */
export interface SettingsWriteFence {
  protected: { namespaces: readonly string[]; error: string };
  codeOwned: { namespaces: readonly string[]; code: string; error: string };
}

/** The extra deps a write route reads: the ledger to resolve aliases through and the fence policy. */
export interface SettingsWriteRouteBaseDeps extends SettingsRouteBaseDeps {
  settingsRepo: SettingsRepoPort;
  writeFence: SettingsWriteFence;
}

/** Reads another principal's user layer only after a second, non-throwing grant check (host-bound). */
export type SettingsReadTargetFn = (required: { requestedPrincipalId: string | undefined; callerPrincipalId: string }) => Promise<UserLayerReadTarget>;

/**
 * Refuses with the first matching rung's status/code and the error's own message (the body the
 * hand-written ladder wrote); anything unmapped is rethrown so the host answers its redacted 500.
 * @complexity O(n) in the mapping table length, a small fixed list per route.
 */
const SETTINGS_FAILURE_COPY: Readonly<Record<string, string>> = {
  PRINCIPAL_NOT_FOUND: "Choose a current workspace member for this setting.",
  DEFINITION_NOT_FOUND: "This setting could not be found. Refresh the settings page.",
  DEFINITION_TOMBSTONED: "This setting has been retired.",
  SCOPE_NOT_ALLOWED: "Choose a scope this setting supports.",
  FORBIDDEN: "You do not have permission to change this setting.",
  SECRET_NOT_SUPPORTED: "Store credentials in the site key store instead of settings.",
  DEFINITION_INVALID: "Check the namespace, key and schema of the setting definition.",
  RENAME_RETYPE_CONFLICT: "Check for conflicting setting names or types.",
  ALIAS_DEPTH_EXCEEDED: "Shorten the chain of setting aliases.",
  VALUE_VALIDATION_FAILED: "Check that the value matches the setting type and allowed values.",
};

export function rejectSettingsError({ err, mappings }: { err: unknown; mappings: readonly SettingsErrorMapping[] }, { reporter }: { reporter?: Pick<ErrorReporter, "record"> | undefined } = {}): never {
  const mapping = mappings.find((candidate) => candidate.matches(err));
  if (!mapping) throw err;
  const message = SETTINGS_FAILURE_COPY[mapping.code] ?? "Check the setting before trying again.";
  const copy = recordFailureCopy({ error: err, message, operation: "settings.route", step: "Read or change setting" }, { reporter });
  rejectRoute({ status: mapping.status, error: copy, code: mapping.code });
}

/**
 * Code-owned visitor defaults must not be rewritten into an implicit enable through the generic
 * definition batch, and no generic mutation may reach an owner-only namespace. Both checks run
 * before ANY item writes (definition batches are resolved whole).
 * @complexity As `touchesProtectedNamespaces`, at most twice. No writes.
 */
async function fenceProtectedWrite({ deps, body }: { deps: SettingsWriteRouteBaseDeps; body: unknown }, _optional: Record<string, never> = {}): Promise<void> {
  const { settingsRepo: repo, workspaceId, writeFence } = deps;
  if (Array.isArray((body as { definitions?: unknown } | null)?.definitions)
    && await touchesProtectedNamespaces({ body, repo, workspaceId, namespaces: writeFence.codeOwned.namespaces })) {
    rejectRoute({ status: 400, code: writeFence.codeOwned.code, error: writeFence.codeOwned.error });
  }
  if (await touchesProtectedNamespaces({ body, repo, workspaceId, namespaces: writeFence.protected.namespaces })) {
    rejectRoute({ status: 403, code: "FORBIDDEN", error: writeFence.protected.error });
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
  try {
    await deps.settingsReady;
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

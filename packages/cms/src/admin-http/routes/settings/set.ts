import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";
import type { AdminSettingValueDto } from "@jini-ai/core/contracts/site/cms-settings";
import type { SettingsErrorMapping } from "@jini-ai/core/contracts/site/http-kit-settings";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";
import type { JsonValue } from "@jini-ai/core/primitives";
import {
  ValueValidationFailedError, deriveRequiredPermission, type SettingsService,
} from "@jini-ai/core/settings";

import {
  PRINCIPAL_NOT_FOUND, DEFINITION_NOT_FOUND, DEFINITION_TOMBSTONED, SCOPE_NOT_ALLOWED, FORBIDDEN,
  parseSettingAddress, settingsWriteWorkspace, runSettingsRoute, settingsRouteInput,
  type SettingsRouteInput, type SettingsRoutePrincipal, type SettingsWriteRouteBaseDeps,
} from "./shared.js";

/** The deps this route reads: the write base (readiness, ledger, fence) and the host's settings service. */
interface SettingsSetRouteDeps extends SettingsWriteRouteBaseDeps {
  settingsService: () => Pick<SettingsService, "set">;
}

/** The `catch` ladder `PUT /settings/value` always had, in order. */
export const SET_ERROR_MAPPINGS: readonly SettingsErrorMapping[] = [
  PRINCIPAL_NOT_FOUND,
  DEFINITION_NOT_FOUND,
  DEFINITION_TOMBSTONED,
  SCOPE_NOT_ALLOWED,
  { matches: (e) => e instanceof ValueValidationFailedError, status: 400, code: "VALUE_VALIDATION_FAILED" },
  FORBIDDEN,
];

/**
 * PUT set a setting's value at a scope (SPEC-007 api.spec.md `SETTINGS_SET`,
 * tasks.md T040, AC-24/RT-001). Validates fields and the body workspace BEFORE authorizing (the
 * permission depends on scope and target principal); the service keeps its own inner authorization.
 *
 * Path deviation: see `register-definitions.ts`'s header.
 *
 * `deriveRequiredPermission` (the self-vs-other rule, behavior.spec.md §1.3)
 * computes the permission before this route's own explicit `authorize()`
 * pre-check — the write service's `set()` re-checks the identical permission
 * internally (chokepoint discipline), so this is belt-and-suspenders: the
 * pre-check gives a fast, structured 403 body matching the other
 * routes; the inner check is the real, non-bypassable gate.
 *
 * `PrincipalNotFoundError` (REQ-13/INV-09 — a `scope=user` write targeting a
 * `principalId` that isn't an active principal in the request's workspace)
 * maps to 404, NOT 500 — this was Red-Team RT-001's flagged gap.
 */
export const settingsSetRoute = defineJsonRoute<SettingsRouteInput, AdminSettingValueDto, SettingsSetRouteDeps, SettingsRoutePrincipal>({
  method: "put",
  path: "/api/admin/v1/workspaces/:workspaceId/settings/value",
  parse: (raw) => settingsRouteInput(raw),
  handle: async ({ input, deps, context, authorize }, { reporter } = {}) => ok({ value: await runSettingsRoute({ deps, context, authorize, run: async ({ principal, authorize: auth }) => {
    const parsed = parseSettingAddress({ rawBody: input.body });
    if (!parsed || !("valueJson" in ((input.body ?? {}) as Record<string, unknown>))) {
      rejectRoute({ status: 400, error: "namespace, key, scope (global|workspace|user), and valueJson are required", code: "VALIDATION_ERROR" });
    }
    const { namespace, key, scope, bodyWorkspaceId, principalId } = parsed;
    // Presence, rather than truthiness, permits null, zero, and empty-string writes.
    const valueJson = (input.body as Record<string, unknown>).valueJson as JsonValue;
    // The write target is the ambient workspace, never the body's. See
    // `resolveTargetWorkspaceId` (`@jini-ai/core/settings`) for why a body-named
    // workspace is REJECTED rather than honored: accepting it authorized
    // against this workspace while writing another tenant's row.
    //
    // This also keeps the 2026-07-31 fix it replaces: `scope: "user"` and
    // `scope: "workspace"` writes with no `workspaceId` in the body used to
    // reach the write service's `set()` as `undefined`, which
    // `saveUserValue`/`saveWorkspaceValue` (the settings repo) require and
    // throw on -- a masked 500 for every settings-dialog tab adapter in
    // the host's admin app, none of which send it.
    // Defaulting to `deps.workspaceId` for non-global scopes is what every
    // other settings route already does (`get-effective.ts`,
    // `list-definitions.ts`), because the `:workspaceId` path param is
    // 404-checked against `deps.workspaceId` above (ADR-007).
    const targetWorkspaceId = settingsWriteWorkspace({ workspaceId: deps.workspaceId, bodyWorkspaceId, scope });
    const permission = deriveRequiredPermission({ scope, targetPrincipalId: principalId, callerPrincipalId: principal.id });
    await auth({ permission, entityType: "setting-value" });
    // The ambient workspace this whole route operates within (single-
    // workspace v1) — always `deps.workspaceId`, never a fallback to the
    // caller's own principal id (that fallback is what the write service
    // used internally pre-Phase-5; it breaks `authorize()`'s real
    // `findById({workspaceId, id})` lookup for `scope=global` requests,
    // which never carry a `workspaceId`). Passed through as
    // `authWorkspaceId` below so the inner chokepoint check uses the same
    // value as this pre-check.
    const result = await deps.settingsService().set({
      namespace, key, scope, value: valueJson, workspaceId: targetWorkspaceId, principalId,
      callerPrincipalId: principal.id, authWorkspaceId: deps.workspaceId,
    });
    return { key: `${namespace}.${key}`, scope, value: result.value, revisionSeq: result.revisionSeq };
  } }, { reporter, write: { body: input.body }, mappings: SET_ERROR_MAPPINGS }) }),
});

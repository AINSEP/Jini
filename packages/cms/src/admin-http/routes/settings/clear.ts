import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";
import type { AdminSettingClearedDto } from "@jini-ai/core/contracts/site/cms-settings";
import type { SettingsErrorMapping } from "@jini-ai/core/contracts/site/http-kit-settings";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";
import {
  deriveRequiredPermission, type SettingsService,
} from "@jini-ai/core/settings";

import {
  PRINCIPAL_NOT_FOUND, DEFINITION_NOT_FOUND, DEFINITION_TOMBSTONED, SCOPE_NOT_ALLOWED, FORBIDDEN,
  parseSettingAddress, settingsWriteWorkspace, runSettingsRoute, settingsRouteInput,
  type SettingsRouteInput, type SettingsRoutePrincipal, type SettingsWriteRouteBaseDeps,
} from "./shared.js";

/** The deps this route reads: the write base (readiness, ledger, fence) and the host's settings service. */
interface SettingsClearRouteDeps extends SettingsWriteRouteBaseDeps {
  settingsService: () => Pick<SettingsService, "clear">;
}

/** The `catch` ladder `DELETE /settings/value` always had, in order. */
export const CLEAR_ERROR_MAPPINGS: readonly SettingsErrorMapping[] = [
  PRINCIPAL_NOT_FOUND,
  DEFINITION_NOT_FOUND,
  DEFINITION_TOMBSTONED,
  SCOPE_NOT_ALLOWED,
  FORBIDDEN,
];

/**
 * DELETE clear a setting's value at a scope (SPEC-007 api.spec.md
 * `SETTINGS_CLEAR`, tasks.md T041, AC-24/RT-001). The layer reads as unset again.
 * Validates before authorizing, like set.
 *
 * Mirrors `set.ts`'s shape exactly: same permission-derivation pre-check,
 * same `authWorkspaceId` expression, same `PrincipalNotFoundError`
 * -> 404 mapping (not 500 — the Red-Team RT-001 fix applies equally to
 * clear, since the write service's `clear()` runs the identical
 * `assertTargetPrincipalInWorkspace` check as `set()`).
 */
export const settingsClearRoute = defineJsonRoute<SettingsRouteInput, AdminSettingClearedDto, SettingsClearRouteDeps, SettingsRoutePrincipal>({
  method: "delete",
  path: "/api/admin/v1/workspaces/:workspaceId/settings/value",
  parse: (raw) => settingsRouteInput(raw),
  handle: async ({ input, deps, context, authorize }, { reporter } = {}) => ok({ value: await runSettingsRoute({ deps, context, authorize, run: async ({ principal, authorize: auth }) => {
    const parsed = parseSettingAddress({ rawBody: input.body });
    if (!parsed) {
      rejectRoute({ status: 400, error: "namespace, key, and scope (global|workspace|user) are required", code: "VALIDATION_ERROR" });
    }
    const { namespace, key, scope, bodyWorkspaceId, principalId } = parsed;
    // See `resolveTargetWorkspaceId` (`@jini-ai/core/settings`). This route previously took the write target
    // straight from the body while authorizing against `deps.workspaceId` below — a cross-tenant
    // clear. It also never defaulted for non-global scopes, the same masked-500 gap `set.ts` was
    // fixed for on 2026-07-31 and that its comment flagged here as an unfixed follow-up.
    const targetWorkspaceId = settingsWriteWorkspace({ workspaceId: deps.workspaceId, bodyWorkspaceId, scope });
    const permission = deriveRequiredPermission({ scope, targetPrincipalId: principalId, callerPrincipalId: principal.id });
    await auth({ permission, entityType: "setting-value" });
    // See `set.ts`'s identical comment: always the ambient `deps.workspaceId`,
    // never a fallback to the caller's own principal id.
    const result = await deps.settingsService().clear({
      namespace, key, scope, workspaceId: targetWorkspaceId, principalId, callerPrincipalId: principal.id, authWorkspaceId: deps.workspaceId,
    });
    return { key: `${namespace}.${key}`, scope, value: null, revisionSeq: result.revisionSeq };
  } }, { reporter, write: { body: input.body }, mappings: CLEAR_ERROR_MAPPINGS }) }),
});

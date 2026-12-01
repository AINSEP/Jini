import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";
import type { AdminSettingsRegisterDefinitionsDto } from "@jini-ai/core/contracts/site/cms-settings";
import type { SettingsErrorMapping } from "@jini-ai/core/contracts/site/http-kit-settings";
import { rejectRoute } from "@jini-ai/core/errors/route-refusal";
import {
  applyDefinitions,
  AliasDepthExceededError, DefinitionInvalidError, RenameRetypeConflictError, SecretNotSupportedError,
  type SettingsWriteServiceDeps,
} from "@jini-ai/core/settings";

import {
  DEFINITION_TOMBSTONED, FORBIDDEN,
  runSettingsRoute, settingsRouteInput,
  type SettingsRouteInput, type SettingsRoutePrincipal, type SettingsWriteRouteBaseDeps,
} from "./shared.js";

/** The deps this route reads: the write base plus the host-bound write-service deps (repo, clock,
 * ids, authorizer, principal lookup), built per request as the hand-written route did. */
interface SettingsRegisterDefinitionsRouteDeps extends SettingsWriteRouteBaseDeps {
  writeServiceDeps: () => SettingsWriteServiceDeps;
}

/** The `catch` ladder `POST /settings/definitions` always had, in order. */
const REGISTER_DEFINITIONS_ERROR_MAPPINGS: readonly SettingsErrorMapping[] = [
  { matches: (e) => e instanceof SecretNotSupportedError, status: 400, code: "SECRET_NOT_SUPPORTED" },
  { matches: (e) => e instanceof DefinitionInvalidError, status: 400, code: "DEFINITION_INVALID" },
  { matches: (e) => e instanceof RenameRetypeConflictError, status: 409, code: "RENAME_RETYPE_CONFLICT" },
  { matches: (e) => e instanceof AliasDepthExceededError, status: 409, code: "ALIAS_DEPTH_EXCEEDED" },
  DEFINITION_TOMBSTONED,
  FORBIDDEN,
];

/** Body's `definitions` array, or `null` if it's missing or not an array.
 *  @complexity O(1). */
function parseDefinitionItems({ body }: { body: unknown }, _options: Record<string, never> = {}): unknown[] | null {
  const definitions = (body as { definitions?: unknown } | null)?.definitions;
  return Array.isArray(definitions) ? definitions : null;
}

/**
 * POST register/rename/retype/deprecate/tombstone setting definitions
 * (SPEC-007 api.spec.md `SETTINGS_REGISTER_DEFINITIONS`, tasks.md T038).
 * Authorizes first, then validates the batch shape; items apply in order and an unknown op stops
 * the batch with a 400 (earlier non-register ops have already applied, as before). Registers go
 * last, together.
 *
 * Path deviation: api.spec.md §1 lists the literal path
 * `/api/v1/admin/settings/definitions` (no workspace segment). Every other
 * admin route spec in the CMS mounts under
 * `/api/admin/v1/workspaces/:workspaceId/...` and validates `:workspaceId`
 * against `deps.workspaceId` — this route follows that established convention
 * instead, since v1 is single-workspace and every sibling admin route already
 * does the same 404-on-mismatched-workspace check.
 *
 * Each item's `op` (default `"register"`) routes to the matching Phase-2
 * write-service function. All five share the `settings.definitions.manage`
 * gate — each function re-checks it internally (chokepoint discipline), but
 * this route also pre-checks it once up front for a fast, structured 403
 * (the explicit-authorize-then-call pattern) rather than parsing a thrown
 * `ForbiddenError`'s message.
 *
 * Deviation: `coercionJson` (api.spec.md's field name for `retype`) is
 * declared as an opaque `object` there, but `retypeDefinition` needs a string
 * `coercionTag` naming an already-registered coercer (the settings service's
 * `registerCoercer` registry). This route accepts either a bare string or an
 * object with a `tag` field, falling back to `"identity"` — smallest
 * reasonable bridge between the two shapes, disclosed here rather than
 * silently guessing.
 */
export const settingsRegisterDefinitionsRoute = defineJsonRoute<SettingsRouteInput, AdminSettingsRegisterDefinitionsDto, SettingsRegisterDefinitionsRouteDeps, SettingsRoutePrincipal>({
  method: "post",
  path: "/api/admin/v1/workspaces/:workspaceId/settings/definitions",
  parse: (raw) => settingsRouteInput(raw),
  handle: async ({ input, deps, context, authorize }) => ok({ value: await runSettingsRoute({ deps, context, authorize, run: async ({ principal, authorize: auth }) => {
    await auth({ permission: "settings.definitions.manage", entityType: "setting-definition" });
    const items = parseDefinitionItems({ body: input.body });
    if (!items) rejectRoute({ status: 400, error: "'definitions' must be an array", code: "VALIDATION_ERROR" });
    const result = await applyDefinitions({ deps: deps.writeServiceDeps(), items, callerPrincipalId: principal.id, authWorkspaceId: deps.workspaceId });
    if ("unknownOp" in result) rejectRoute({ status: 400, error: `unknown op '${result.unknownOp}'`, code: "VALIDATION_ERROR" });
    return result;
  } }, { write: { body: input.body }, mappings: REGISTER_DEFINITIONS_ERROR_MAPPINGS }) }),
});

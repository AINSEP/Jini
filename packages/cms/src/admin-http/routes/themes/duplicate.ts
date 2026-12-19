import { ClientFacingError, defineJsonRoute, err, ok, type Result } from "@jini-ai/core/contracts/server";
import { rejectClientFacing } from "../../../core/client-facing-refusal.js";

import { authorizeThemes, type ThemeRoutePrincipal } from "./shared.js";

/** Every refusal the host's duplication service raises (each one fixable by a different input). */
export type ThemeDuplicateRefusalCode =
  | "SOURCE_NOT_FOUND" | "INVALID_NAME" | "INVALID_ID" | "ID_TAKEN" | "SOURCE_NOT_COPYABLE" | "SYMLINK" | "TOO_LARGE" | "BAD_MANIFEST";

/** HTTP status per refusal: an unknown source is a 404, a taken id a 409, everything else bad input. */
export const THEME_DUPLICATE_ERROR_STATUS: Readonly<Record<ThemeDuplicateRefusalCode, number>> = {
  SOURCE_NOT_FOUND: 404,
  ID_TAKEN: 409,
  INVALID_NAME: 400,
  INVALID_ID: 400,
  SOURCE_NOT_COPYABLE: 400,
  SYMLINK: 400,
  TOO_LARGE: 400,
  BAD_MANIFEST: 400,
};

/** How much of the source theme a duplicate copies: everything, or only its templates and structure. */
export type ThemeDuplicateMode = "full" | "structure-only";

/** The route's input after the body's coercion rules; `mode` defaults to `"full"`. */
interface ThemeDuplicateInput { sourceThemeId: string; newName: string; newId: string | undefined; mode: ThemeDuplicateMode }

/**
 * The host's duplication service: copies one discovered theme into a new folder and rescans, so the
 * copy is already in the live theme list. `mode` is `"structure-only"` when the caller asked for a
 * copy without stylesheets or style tokens (absent means the ordinary full copy). `theme` is the copy
 * as discovery loaded it (absent when it did not load). Throws a refusal the host's
 * {@link ThemeDuplicateRouteDeps.duplicateThemeErrorCode} recognizes.
 */
type ThemeDuplicateFn = (
  required: { sourceThemeId: string; newName: string },
  optional: { newId?: string | undefined; mode?: ThemeDuplicateMode | undefined },
) => {
  result: { id: string; name: string; tier: string; sourceThemeId: string; files: number };
  theme: { status: string; errors: readonly string[] } | undefined;
};

/** The 201 body: the copy's identity, its source, how many files were copied, and the refreshed catalogue. */
interface ThemeDuplicateEnvelope {
  theme: { id: string; name: string; tier: string; status: string; errors: readonly string[] };
  sourceThemeId: string;
  files: number;
  availableThemeIds: string[];
}

/** The deps this route reads. */
export interface ThemeDuplicateRouteDeps {
  workspaceId: string;
  duplicateTheme: ThemeDuplicateFn;
  /** Opt in when the duplication service implements structure-only copies. Defaults to full-only. */
  supportsStructureOnly?: boolean;
  /** Asks the host's preview pipeline to re-capture card previews for the themes directory. */
  refreshThemePreviews: () => void;
  catalogThemeIds: () => string[];
  /** The refusal code of a host duplication error, or `undefined` for any other failure. */
  duplicateThemeErrorCode: (required: { err: unknown }) => ThemeDuplicateRefusalCode | undefined;
}

/** Nullish fields preserve the existing defaults; JSON scalars preserve legacy inputs. */
function isOptionalScalar(value: unknown): value is string | number | boolean | null | undefined {
  return value === null || value === undefined || typeof value === "string" ||
    typeof value === "number" || typeof value === "boolean";
}

/** Parse the scalar fields after the duplication mode has been resolved. */
function parseDuplicateFields(
  { sourceThemeId, newName, newId, mode }: { sourceThemeId: unknown; newName: unknown; newId: unknown; mode: ThemeDuplicateMode },
): Result<ThemeDuplicateInput> {
  // Keep scalar defaults and conversions while refusing structured input on every identifier field.
  for (const [field, value] of Object.entries({ themeId: sourceThemeId, newName, newId })) {
    if (!isOptionalScalar(value)) {
      return err({ error: { code: "BAD_REQUEST", message: `${field} must be a scalar value` } });
    }
  }
  return ok({ value: {
    sourceThemeId: String(sourceThemeId ?? ""),
    newName: String(newName ?? ""),
    newId: typeof newId === "string" && newId.length > 0 ? newId : undefined,
    mode,
  } });
}

/**
 * Keep the HTTP body's coercion rules separate from the duplication service's validation: a missing
 * or non-object body reads as no fields. Scalar names are stringified (the service refuses `""`),
 * and only a non-empty string `newId` is passed on. Structured field values are refused.
 * `mode` is the one closed set: absent reads as `"full"`, and anything else (including an explicit
 * `null`) is refused here with the accepted names rather than reaching the host as an unknown string.
 * @complexity O(1).
 */
function duplicateInput({ body, sourceThemeId }: { body: unknown; sourceThemeId: unknown }, _optional: Record<string, never> = {}): Result<ThemeDuplicateInput> {
  const record = (body ?? {}) as Record<string, unknown>;
  const mode = record.mode === undefined ? "full" : record.mode;
  if (mode !== "full" && mode !== "structure-only") {
    return err({ error: { code: "BAD_REQUEST", message: "mode must be 'full' or 'structure-only'" } });
  }
  return parseDuplicateFields({ sourceThemeId, newName: record.newName, newId: record.newId, mode });
}

/**
 * POST — duplicate one discovered theme into a new theme folder (the Themes screen's Duplicate
 * action). Body: `{ newName: string, newId?: string, mode?: "full" | "structure-only" }`.
 *
 * `mode: "structure-only"` asks the host's service for the templates and structure without the
 * source's stylesheets or style tokens, so the copy stays unstyled (the host marks it as such and
 * activating it refuses until it is styled). Absent or `"full"` copies the whole theme.
 *
 * Calls the SAME duplication service the `theme_duplicate` agent tool calls — what id a copy gets and
 * what is refused cannot differ between the screen and the assistant. The service rescans before
 * returning, so the response's `availableThemeIds` already includes the copy.
 *
 * Gated on `theme.edit` (the tool's permission): this creates theme source, which is more than
 * `theme.set`'s "choose among existing themes". Never activates — the screen's own Activate button
 * does that as a separate, deliberate step.
 */
export const themeDuplicateRoute = defineJsonRoute<ThemeDuplicateInput, ThemeDuplicateEnvelope, ThemeDuplicateRouteDeps, ThemeRoutePrincipal>({
  method: "post",
  path: "/api/admin/v1/workspaces/:workspaceId/themes/:themeId/duplicate",
  parse: (raw) => duplicateInput({ body: raw.body, sourceThemeId: raw.params.themeId }),
  handle: async ({ input, deps, authorize }) => {
    await authorizeThemes({ authorize, permission: "theme.edit", entityType: "theme" });
    // Legacy services can ignore the mode argument, so require opt-in before creating a copy.
    if (input.mode === "structure-only" && deps.supportsStructureOnly !== true) {
      return rejectClientFacing({ status: 400, refusal: new ClientFacingError({ apiError: {
        code: "THEME_DUPLICATE_MODE_UNSUPPORTED",
        message: "This host cannot duplicate theme structure without styles. Choose 'full' or configure a service that supports 'structure-only'.",
      } }) });
    }
    try {
      const { result, theme } = deps.duplicateTheme({ sourceThemeId: input.sourceThemeId, newName: input.newName }, { newId: input.newId, mode: input.mode });
      deps.refreshThemePreviews();
      return ok({ value: {
        theme: { id: result.id, name: result.name, tier: result.tier, status: theme?.status ?? "invalid", errors: theme?.errors ?? [] },
        sourceThemeId: result.sourceThemeId,
        files: result.files,
        availableThemeIds: deps.catalogThemeIds(),
      } });
    } catch (err) {
      const code = deps.duplicateThemeErrorCode({ err });
      if (code === undefined) throw err;
      return rejectClientFacing({ status: THEME_DUPLICATE_ERROR_STATUS[code], refusal: new ClientFacingError({ apiError: { code: code, message: err instanceof Error ? err.message : String(err) } }) });
    }
  },
}, { successStatus: 201 });

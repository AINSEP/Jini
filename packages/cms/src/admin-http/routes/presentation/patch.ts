import { ClientFacingError, defineJsonRoute, ok } from "@jini-ai/core/contracts/server";
import { rejectClientFacing } from "../../../core/client-facing-refusal.js";

import { PresentationSettingsNotFoundError, PresentationSettingsValidationError } from "../../../presentation/presentation.js";
import type { PresentationSettingsRecord } from "../../../presentation/presentation.js";
import { authorizeThemeSet, type PresentationRoutePrincipal, type PresentationThemeView } from "./shared.js";

/**
 * @file `PATCH /api/admin/v1/workspaces/:workspaceId/presentation` — switch the active theme.
 *
 * Gated by `theme.set`. The write itself is the host's (`setActiveTheme`, bound to its presentation
 * repo, tracker, clock and the write allowlist for the requested id), as are theme discovery, the
 * preview-refresh signal and the response DTO. An unexpected failure is rethrown: the host answers
 * it with its operation-only failure copy.
 */

/** The carrier's code for the message-only presentation refusals; `includeCode: false` keeps it off the wire (this body never carried a code). */
const UNCODED_PRESENTATION_REFUSAL = "PRESENTATION_REFUSED";

/** One card of the PATCH response's theme list (the GET adds preview fields; this route never did). */
export interface PresentationPatchThemeCard { id: string; name: string; tier: string; apiVersion: number | undefined }

/** The fields the host's response DTO is built from. */
export interface PresentationPatchResponseFields {
  settings: PresentationSettingsRecord;
  availableThemeIds: string[];
  availableThemes: PresentationPatchThemeCard[];
  activeThemeTemplates: string[];
  activeThemeStaticPageIds: string[];
}

/** The deps this route reads. */
export interface PresentationPatchRouteDeps {
  workspaceId: string;
  /** The host's active-theme write for this workspace, as `actorId` (source "admin"). */
  setActiveTheme: (required: { activeThemeId: string; actorId: string }) => Promise<{ settings: PresentationSettingsRecord }>;
  /** Whether a write failure is the host's "this theme needs styling first" refusal (a 400). */
  isThemeStylingRequired: (required: { err: unknown }) => boolean;
  themes: () => readonly PresentationThemeView[];
  /** The READ catalogue of pickable theme ids (valid themes only — never the write allowlist). */
  catalogThemeIds: () => string[];
  findStoredTheme: (required: { id: string }) => PresentationThemeView | undefined;
  /** Signals open theme previews that the active theme changed. */
  requestThemePreviewRefresh: () => void;
  toPresentationResponse: (required: PresentationPatchResponseFields) => object;
}

/** The response, recomputed from the NEWLY active theme so both template pickers follow the switch.
 * @complexity O(t) in the discovered theme count. */
function patchResponse({ settings, deps }: { settings: PresentationSettingsRecord; deps: PresentationPatchRouteDeps }, _optional: Record<string, never> = {}): object {
  const activeTheme = deps.findStoredTheme({ id: settings.activeThemeId });
  deps.requestThemePreviewRefresh();
  const availableThemes = deps.themes()
    .filter((t) => t.status === "valid")
    .map((t) => ({ id: t.manifest.id, name: t.manifest.name, tier: t.manifest.tier, apiVersion: t.manifest.apiVersion }));
  return deps.toPresentationResponse({
    settings,
    // The read catalogue, NOT the write allowlist the write validated against (that one carries the
    // "no theme" id, which would render a blank picker card on the request that turns the theme off).
    availableThemeIds: deps.catalogThemeIds(),
    availableThemes,
    activeThemeTemplates: [...(activeTheme?.manifest.templates ?? [])],
    activeThemeStaticPageIds: activeTheme ? Object.keys(activeTheme.pages) : [],
  });
}

/**
 * The error the host's styling-required predicate recognizes, the caught error itself or the
 * deepest of its causes: a host may wrap its styling refusal in a generic presentation error,
 * and the wrapper's message ("Choose a valid theme…") is not the one that tells the operator
 * what to do. Returns `undefined` when nothing in the chain is a styling refusal.
 * @complexity O(depth of the cause chain).
 */
function stylingRequiredError({ err, isThemeStylingRequired }: {
  err: unknown;
  isThemeStylingRequired: PresentationPatchRouteDeps["isThemeStylingRequired"];
}, _optional: Record<string, never> = {}): Error | undefined {
  const seen = new Set<unknown>();
  let match: Error | undefined;
  let current: unknown = err;
  while (current instanceof Error && !seen.has(current)) {
    if (isThemeStylingRequired({ err: current })) match = current;
    seen.add(current);
    current = current.cause;
  }
  return match;
}

export const presentationPatchRoute = defineJsonRoute<{ activeThemeId: string }, object, PresentationPatchRouteDeps, PresentationRoutePrincipal>({
  method: "patch",
  path: "/api/admin/v1/workspaces/:workspaceId/presentation",
  // Missing values become ""; the write's allowlist supplies the validation refusal.
  parse: (raw) => ok({ value: { activeThemeId: String((raw.body as { activeThemeId?: unknown } | null)?.activeThemeId ?? "") } }),
  handle: async ({ input, deps, context, authorize }) => {
    // One ladder over the whole request, as the hand-written route's single `try` covered it.
    try {
      await authorizeThemeSet({ authorize });
      if (!context) throw new Error("presentation admin route has no authenticated principal");
      const { settings } = await deps.setActiveTheme({ activeThemeId: input.activeThemeId, actorId: context.id });
      return ok({ value: patchResponse({ settings, deps }) });
    } catch (err) {
      // The styling refusal first: its own message says what to do, and a generic validation
      // wrapper around it must not win just because the wrapper is also a presentation error.
      const stylingRequired = stylingRequiredError({ err, isThemeStylingRequired: deps.isThemeStylingRequired });
      if (stylingRequired) {
        rejectClientFacing({ status: 400, refusal: new ClientFacingError({ apiError: { code: UNCODED_PRESENTATION_REFUSAL, message: stylingRequired.message } }) }, { includeCode: false });
      }
      if (err instanceof PresentationSettingsValidationError) {
        rejectClientFacing({ status: 400, refusal: new ClientFacingError({ apiError: { code: UNCODED_PRESENTATION_REFUSAL, message: err.message } }) }, { includeCode: false });
      }
      if (err instanceof PresentationSettingsNotFoundError) rejectClientFacing({ status: 404, refusal: new ClientFacingError({ apiError: { code: UNCODED_PRESENTATION_REFUSAL, message: err.message } }) }, { includeCode: false });
      throw err;
    }
  },
});

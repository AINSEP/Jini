import { ToolInputError } from "@jini-ai/core";

import { MAX_URL_LENGTH, WEB_SCREENSHOT_TOOL_ID, type OpenOwnSite, type OwnSiteServer } from "./web-screenshot.js";

/**
 * @file The own-site opener behind `web_screenshot_page`'s `sitePath`, `entryId` and `themeId`:
 * checks the theme against this site's discovered themes, resolves a draft entry id to the admin's
 * preview path, then boots the per-call loopback server with that theme as a render override
 * (`openLoopbackSiteServer` -> `RouteDeps.createSiteApp({ themeId })`).
 *
 * Why the check lives here and not in the render: the site render (`resolveActiveTheme`) quietly
 * falls back to the default theme for an unknown or invalid id, which is right for visitors but would
 * hand the agent a picture of the WRONG theme to compare against its reference (2026-10-08, the
 * "match a reference site" loop in the host theme skill, Part C).
 *
 * Every capture's app also leaves out the cookie consent layer (`consentAudit`): with the banner on
 * by default, each picture showed it over the page and the agent could not judge the layout
 * (2026-10-27). The option belongs to this throwaway app only; visitors still get the banner.
 */

/** The slice of a discovered theme this needs (`DiscoveredTheme` satisfies it structurally). */
export interface RenderableTheme { manifest: { id: string }; status: string }

/** Boots this site's app on a loopback origin; `optional.themeId` is the render override and
 * `optional.consentAudit` leaves out the cookie consent layer. */
export type OpenLoopbackSite = (required: {}, optional: { themeId?: string; consentAudit?: true }) => Promise<OwnSiteServer>;

/** Turns a content entry id into the root-relative preview path this site's admin uses for that draft. */
export type ResolvePreviewPath = (required: { entryId: string; principalId?: string }) => string | Promise<string>;

function refusal({ message }: { message: string }, _optional = {}): ToolInputError {
  return new ToolInputError({ message: `${WEB_SCREENSHOT_TOOL_ID}: ${message}` });
}

async function resolvePreview({ entryId, principalId, resolvePreviewPath }: { entryId: string; principalId: string | undefined; resolvePreviewPath: ResolvePreviewPath | undefined }, _optional = {}): Promise<string> {
  if (!resolvePreviewPath) throw refusal({ message: `entryId '${entryId}' needs a preview URL resolver, and this assistant did not supply one (resolvePreviewPath). Pass sitePath or url instead.` });
  const path = await resolvePreviewPath({ entryId, ...(principalId === undefined ? {} : { principalId }) });
  const invalid = typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || path.includes("\\") || path.length > MAX_URL_LENGTH || /[\u0000-\u001f]/.test(path);
  if (invalid) throw refusal({ message: `resolvePreviewPath returned an invalid preview path for entryId '${entryId}'; it must be a root-relative path on this site, e.g. '/preview/entry/123'.` });
  return path;
}

/**
 * @param required.themes - The boot-discovered roster. Read per call: discovery and `theme_duplicate`
 *   mutate it in place, so a copy made after boot is visible without a restart.
 * @param required.openLoopback - Boots the server (`openLoopbackSiteServer` over the site's deps).
 * @param required.resolvePreviewPath - The host's admin preview route for a draft entry; omitted, `entryId` is refused.
 * @returns An {@link OpenOwnSite}. It throws ToolInputError for an unknown or invalid `themeId` or an
 *   unresolvable `entryId`, before booting anything.
 * @complexity O(themes) per call.
 */
export function createOwnSiteOpener(
  { themes, openLoopback, resolvePreviewPath }: { themes: readonly RenderableTheme[]; openLoopback: OpenLoopbackSite; resolvePreviewPath?: ResolvePreviewPath },
  _optional = {},
): OpenOwnSite {
  return async (_required = {}, { themeId, entryId, principalId } = {}) => {
    if (themeId !== undefined) {
      const theme = themes.find((candidate) => candidate.manifest.id === themeId);
      if (!theme) {
        const installed = themes.filter((candidate) => candidate.status === "valid").map((candidate) => candidate.manifest.id);
        throw refusal({ message: `themeId '${themeId}' is not an installed theme. Installed themes: ${installed.join(", ") || "none"}.` });
      }
      if (theme.status !== "valid") throw refusal({ message: `themeId '${themeId}' is installed but invalid (it fails theme validation), so the site would render a different theme instead. Fix the theme first.` });
    }
    const previewPath = entryId === undefined ? undefined : await resolvePreview({ entryId, principalId, resolvePreviewPath });
    const server = themeId === undefined ? await openLoopback({}, { consentAudit: true }) : await openLoopback({}, { themeId, consentAudit: true });
    return previewPath === undefined ? server : { ...server, previewPath };
  };
}

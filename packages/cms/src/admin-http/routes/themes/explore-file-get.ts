import { themeFileHash } from "./theme-file-hash.js";
import { defineJsonRoute, ok } from "@jini-ai/core/contracts/server";

import {
  findExploreTheme, rejectThemeFileError, themeIdParam,
  type ExploreTheme, type ExploreThemeLookupDeps, type ThemeExplorePrincipal, type ThemeFileErrorDeps,
} from "./explore-shared.js";

/** One file's source: a physical file, or a read-only source the theme inherits from its bundle. */
type ThemeFileGetResponse = { path: string; content: string; hash: string; supportsExpectedHash?: true } | { path: string; content: string; hash: string; inherited: true; editable: false };

/** The deps this route reads. */
export interface ThemeFileGetRouteDeps extends ExploreThemeLookupDeps, ThemeFileErrorDeps {
  /** Reads one file's UTF-8 text through the host's containment helper (refuses escapes and oversized files). */
  readThemeFile(required: { theme: ExploreTheme; path: string }): string;
  /** Advertise conditional writes only when PUT has a reader for the same file contents. */
  supportsExpectedHash?: boolean;
}

/**
 * GET the raw source of one file inside a theme (`?path=`). A virtual inherited template source is
 * answered from the loader's own map and flagged read-only, so View Template's Explore link can open
 * it without it masquerading as an editable physical file.
 */
export const themeFileGetRoute = defineJsonRoute<{ themeId: string; path: string }, ThemeFileGetResponse, ThemeFileGetRouteDeps, ThemeExplorePrincipal>({
  method: "get",
  path: "/api/admin/v1/workspaces/:workspaceId/themes/:themeId/file",
  parse: (raw) => ok({ value: { themeId: themeIdParam(raw.params), path: String((raw.query as Record<string, unknown>).path ?? "") } }),
  handle: async ({ input, deps, authorize }) => {
    const theme = await findExploreTheme({ deps, themeId: input.themeId, authorize });
    const { path } = input;
    const inherited = theme.inheritedTemplateSources ?? {};
    if (Object.hasOwn(inherited, path)) {
      const content = inherited[path] as string;
      return ok({ value: { path, content, hash: themeFileHash({ content }), inherited: true as const, editable: false as const } });
    }
    try {
      const content = deps.readThemeFile({ theme, path });
      const conditional = deps.supportsExpectedHash ? { supportsExpectedHash: true as const } : {};
      return ok({ value: { path, content, hash: themeFileHash({ content }), ...conditional } });
    } catch (err) {
      return rejectThemeFileError({ err, deps });
    }
  },
});

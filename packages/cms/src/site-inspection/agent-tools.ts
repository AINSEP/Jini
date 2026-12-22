import { defineTool } from "@jini-ai/core";
import type { AgentToolDefinition as SharedAgentToolDefinition } from "@jini-ai/core";
import { SITE_CAPABILITIES_SECTION_NAMES } from "./site-capabilities.js";
import { SITE_PROFILE_SECTION_NAMES, DEFAULT_PAGE_ITEMS, MAX_PAGE_ITEMS } from "./site-profile.js";

export type AgentToolSideEffect = "none" | "mutates-durable-state" | "mints-token";

export type AgentToolDefinition = SharedAgentToolDefinition & { sideEffects: AgentToolSideEffect };

function sectionSelectorSchema({ vocabulary, description }: { vocabulary: readonly string[]; description: string }) {
  return {
    type: "array", minItems: 1, uniqueItems: true,
    items: { type: "string", enum: [...vocabulary] },
    description,
  } as const;
}

const SITE_PROFILE_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    sections: sectionSelectorSchema({
      vocabulary: SITE_PROFILE_SECTION_NAMES,
      description: "Which sections to collect. Omit to collect all of them. Ask for only what you need — the cost of this call is the context tokens the answer occupies, not database time.",
    }),
    pageLimit: {
      type: "integer",
      minimum: 1,
      maximum: MAX_PAGE_ITEMS,
      description: `How many page/post rows to list in the 'pages' section. Default ${DEFAULT_PAGE_ITEMS}, hard maximum ${MAX_PAGE_ITEMS}. Totals and per-kind/per-status counts always reflect EVERY row regardless of this cap.`,
    },
  },
} as const;

const SITE_CAPABILITIES_INPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    sections: sectionSelectorSchema({
      vocabulary: SITE_CAPABILITIES_SECTION_NAMES,
      description: "Which sections to return. Omit for all three. The tools section is the large one; ask for only 'adminScreens' or 'contentTypes' when that is all you need.",
    }),
  },
} as const;

export function createFetchPublishedPageInputSchema({ maxPathLength, bodyBytes: { defaultMax, hardMax } }: {
  maxPathLength: number; bodyBytes: { defaultMax: number; hardMax: number };
}, _optional: Record<string, never> = {}) {
  return {
  type: "object",
  additionalProperties: false,
  required: ["path"],
  properties: {
    path: {
      type: "string",
      minLength: 1,
      maxLength: maxPathLength,
      description:
        "A root-relative path on THIS site, e.g. '/', '/about', '/blog/hello?page=2', '/robots.txt'. Must start with '/'. A full URL, a remote host, a protocol-relative '//host' path, a '..' segment, or anything under '/api/' is refused — this tool only ever fetches this site's own published routes.",
    },
    find: { type: "string", minLength: 1, maxLength: 200, description: "Case-insensitive plain substring; returns up to 20 snippets and total matches in available text." },
    textOnly: { type: "boolean", description: "Strip scripts, styles, comments and markup; decode entities before capping/searching." },
    maxBytes: {
      type: "integer",
      minimum: 1,
      maximum: hardMax,
      description: `Body bytes to return before truncating. Default ${defaultMax}; hard maximum ${hardMax}. The response reports 'truncated' when the cap stopped the read.`,
    },
  },
} as const;
}

interface SiteInspectionCatalogOptions {
  readPermission: string; capabilitiesVisibilityPermission: string; maxPathLength: number;
  bodyBytes: { defaultMax: number; hardMax: number };
  descriptions: { profile: string; capabilities: string; live: string; published: string };
}

function siteOverviewTools({ readPermission, capabilitiesVisibilityPermission, descriptions }: SiteInspectionCatalogOptions): AgentToolDefinition[] {
  return [
    defineTool({
      name: "site_get_profile",
      inputExample: { pageLimit: 5 },
      purpose: "Summarize what is on the site and how it is set up.",
      description: [
        "Summarize what is on the site and how it is set up.",
        "Use when: You need a site overview or inventory before deciding what to inspect.",
        "Don't use when: You want to know which actions the app can perform. Use site_describe_capabilities.",
        "Arguments: Choose only the sections you need. The page limit changes how many samples are shown, while totals include all records.",
        "Returns: The requested site sections, including counts and listed items where available.",
        "Side effects: Reads the site without making changes.",
        "Fails when: Access is denied or the requested site details cannot be read.",
      ].join("\n"),
      usageNotes: descriptions.profile,
      sideEffects: "none",
      authorization: { permission: readPermission },
      inputSchema: SITE_PROFILE_INPUT_SCHEMA,
    }),
    defineTool({
      name: "site_describe_capabilities",
      inputExample: { sections: ["contentTypes"] },
      purpose: "List the tools, admin screens, and content types available on this site.",
      description: [
        "List the tools, admin screens, and content types available on this site.",
        "Use when: You need a broad view of what the site can do or where to manage something.",
        "Don't use when: You know the task and want the most relevant tools. Use search_tools.",
        "Arguments: Choose specific sections when you only need screens or content types.",
        "Returns: The requested parts of the capability directory. A section you may not read is marked forbidden and has no entries. Listed entries are not filtered by your permissions; each tool and screen checks its own when used.",
        "Side effects: Reads the directory without opening screens or running tools.",
        "Fails when: Access is denied or the directory cannot be loaded.",
      ].join("\n"),
      usageNotes: descriptions.capabilities,
      sideEffects: "none",
      authorization: { permission: capabilitiesVisibilityPermission },
      inputSchema: SITE_CAPABILITIES_INPUT_SCHEMA,
    }),
  ];
}

function sitePageReadTools({ readPermission, maxPathLength, bodyBytes, descriptions }: SiteInspectionCatalogOptions): AgentToolDefinition[] {
  const publishedPageSchema = createFetchPublishedPageInputSchema({ maxPathLength, bodyBytes });
  return [
    defineTool({
      name: "fetch_live_url",
      inputExample: { path: "/", textOnly: true },
      purpose: "Read a page from the site visitors reach on the public internet.",
      description: [
        "Read a page from the site visitors reach on the public internet.",
        "Use when: You need to verify what is actually deployed or check for a phrase on the live site.",
        "Don't use when: You need the published version served locally. Use fetch_published_page.",
        "Arguments: Pass a site-relative path. Choose a saved HTTPS origin if more than one is available. Use find for a phrase or textOnly for visible text.",
        "Returns: The HTTP status and bounded response body or matching text snippets.",
        "Side effects: Makes a normal public request, which may count as a visit.",
        "Fails when: The origin is unknown or ambiguous, the request is invalid, or the public site cannot be reached.",
      ].join("\n"),
      usageNotes: descriptions.live,
      sideEffects: "none",
      authorization: { permission: readPermission },
      inputSchema: { ...publishedPageSchema, properties: {
        ...publishedPageSchema.properties,
        origin: { type: "string", description: "Saved live HTTPS origin. Omit when exactly one is known; ambiguous/unknown selection lists the known origins." },
      } },
    }),
    defineTool({
      name: "fetch_published_page",
      inputExample: { path: "/", textOnly: true },
      purpose: "Read a published page as served by this site locally.",
      description: [
        "Read a published page as served by this site locally.",
        "Use when: You need to check the locally published output or find text as a visitor would see it.",
        "Don't use when: You need to verify an external public deployment. Use fetch_live_url.",
        "Arguments: Pass a path starting with one slash. Use find for a phrase or textOnly for visible text.",
        "Returns: The HTTP status and bounded response body or matching text snippets.",
        "Side effects: Makes a normal read request. Visiting a redirect may count as a redirect hit.",
        "Fails when: The path is invalid or outside this site’s published routes, or the local page cannot be reached.",
      ].join("\n"),
      usageNotes: descriptions.published,
      // The handler issues one ordinary GET against this site's own public surface — the same thing
      // the static exporter (the host's `features/site-export/site-exporter.ts`) does for every route, and the same thing any
      // visitor does. It writes nothing itself. One disclosed caveat rather than a silent one: a path
      // that matches a live redirect rule records a redirect HIT through the ordinary redirect
      // middleware, exactly as a real visit to that path would. That is an analytics counter moving,
      // not state this tool authored, so it is classified with the other read tools.
      sideEffects: "none",
      authorization: { permission: readPermission },
      inputSchema: publishedPageSchema,
    }),
  ];
}

/**
 * Every agent-callable tool this domain exposes. Every entry is wired — there is no
 * `unwiredToolIds` set in `tool-registrations.ts`, which means any future catalog entry added
 * without a handler is a build failure.
 */
export function createSiteInspectionAgentToolCatalog(options: SiteInspectionCatalogOptions, _optional: Record<string, never> = {}): readonly AgentToolDefinition[] {
  return [...siteOverviewTools(options), ...sitePageReadTools(options)];
}

import type { AgentToolDefinition } from "@jini-ai/core";
/**
 * @file The site-evidence domain's agent-tool catalog — one tool, `site_collect_page_evidence`.
 *
 * **Why this is a native first-party tool and not part of the host's `site-compliance` Agent Plugin.**
 * Two independent reasons, both load-bearing:
 *
 * 1. An Agent Plugin's tool-bearing surface is its `mcp.json`'s `mcpServers`, which declares a
 *    remote or locally-spawned MCP server — never a first-party host tool implementation like this
 *    one (the host's agent-plugin capability projection now federates an auto-admitted REMOTE server's
 *    own advertised tools; see its 2026-09-10 header — but that path exists for a plugin naming a
 *    real MCP endpoint, not for embedding native code such as this domain's handler). A tool
 *    implemented here has no `mcp.json` shape to declare itself under at all.
 * 2. Observing what a published page actually renders is not a compliance-only need. SEO checks,
 *    theme QA, link checking, and "did my page actually deploy" all want the same evidence.
 *    Burying it in a compliance package would strand a general capability in one silo and make the
 *    model's tool-selection problem worse by adding a narrow verb where a general one belongs.
 *
 * **What this tool deliberately does not do.** It does not evaluate anything. There is no `pass`,
 * no `score`, no rule id, no severity. The description below says so to the model in as many words,
 * because a tool whose output looked like a verdict would make the compliance skill's own
 * "evidence, never a verdict" contract unenforceable — the verdict would already have been asserted
 * upstream of the reasoning that is supposed to be constrained.
 */

export const SITE_EVIDENCE_TOOL_ID = "site_collect_page_evidence";

export const siteEvidenceAgentToolCatalog: AgentToolDefinition[] = [
  {
    name: SITE_EVIDENCE_TOOL_ID,
    purpose: "Load up to 5 pages of this site in a headless browser and report observed evidence without verdicts.",
    description:
      "Loads pages of THIS site in a real headless browser and reports what was actually observed: " +
      "cookies set (names, domains, flags — never values), network requests attempted (method, host, " +
      "path, resource type, and whether they fired before or after a consent click), response headers, " +
      "the page title/lang/text, and the rendered accessibility structure (landmarks, heading outline, " +
      "image alt text, form-control label associations, and colour-contrast samples) — each with the CSS " +
      "selector it came from.\n" +
      "Use when: You need observed browser evidence a configuration snapshot cannot prove — whether a " +
      "tracking cookie fires before consent, whether a consent banner renders, whether a policy page is " +
      "reachable or placeholder text, whether headings and labels exist in published output, or (only " +
      "when the user asks for performance diagnosis, with collectPerformance=true) heap, DOM, hidden " +
      "panels, iframes, long tasks and plain-language suspects.\n" +
      "Don't use when: You want to inspect the user's open interactive admin tab — use page.find_elements, " +
      "page.read_text or page.context instead (this loads a fresh anonymous page, not an open tab). To " +
      "search the public web or external hosts, use web_search instead — this tool only loads paths on " +
      "this site's own origin.\n" +
      "Arguments: paths (required array of 1–5 site-relative paths, never URLs, e.g. '/' or '/pricing'; " +
      "absolute URLs, protocol-relative paths and '..' segments are skipped as 'invalid-path', and paths " +
      "past 5 are skipped as 'page-cap'). Optional consentAcceptSelector (CSS selector clicked once after " +
      "initial observation to record 'after'-phase behaviour), collectAccessibility (defaults to true; " +
      "set false to omit the accessibility walk), and collectPerformance (defaults to false; set true " +
      "only when the user asks for performance diagnosis).\n" +
      "Returns: { schemaVersion: '1', collectedAt, origin, browser: { status: 'available' } | { status: 'unavailable', reason }, " +
      "consentTransition, limits, pages: [{ path, url, observation }], skipped: [{ path, reason, message }], disclaimer }. " +
      "Skipped reasons are 'invalid-path', 'page-cap', 'deadline', 'browser-unavailable', 'off-origin-redirect' and 'navigation-failed'. " +
      "IT REPORTS EVIDENCE, NOT VERDICTS: there is no pass/fail, no score, and no compliance assessment, " +
      "the absence of an observation is never evidence that something is absent, and a page in 'skipped' was not inspected at all.\n" +
      "Side effects: None — read-only; loads fresh anonymous pages on this site's verified origin only " +
      "(15s per page, 60s total budget), never submits a form or any non-GET request that writes data, never returns cookie " +
      "values, and persists nothing.\n" +
      "Fails when: Caller lacks content.read authorization, input fails validation, or the workspace has " +
      "no verified canonical origin (OriginNotVerifiedError can propagate from the origin port). Browser unavailability, timeouts, " +
      "off-origin redirects and per-page load errors are reported in browser/skipped rather than throwing.",
    metadata: {
      search: {
        keywords: "site evidence browser cookies network requests accessibility contrast headers performance audit check compliance verify rendered really does prove tracking consent",
        queries: [
          "Check what cookies and network requests fire on my published site before consent.",
          "Inspect the live rendered headings, alt text and form labels on my homepage.",
        ],
      },
    },
    sideEffects: "none",
    authorization: { permission: "content.read" },
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["paths"],
      properties: {
        paths: {
          type: "array",
          minItems: 1,
          maxItems: 5,
          items: {
            type: "string",
            description:
              "A site-relative path on THIS site, e.g. '/', '/pricing', '/legal/privacy'. Absolute URLs, " +
              "protocol-relative paths, and '..' segments are refused and reported in 'skipped'.",
          },
          description: "Up to 5 site-relative paths to load. Anything past the 5th is returned in 'skipped' with reason 'page-cap'.",
        },
        consentAcceptSelector: {
          type: "string",
          description:
            "Optional CSS selector for this site's own consent-accept control (ask the operator for it). " +
            "When given, the tool clicks it once after the first observation and marks everything seen " +
            "afterwards with phase 'after', which is the only way to tell gated behaviour from ungated. " +
            "When omitted, every observation is phase 'before' and nothing in the result says what " +
            "changes on acceptance.",
        },
        collectPerformance: {
          type: "boolean",
          description: "On-demand only. Defaults false. Numeric performance sample of a fresh anonymous page; unavailable APIs are explicit. Does not inspect an existing signed-in admin tab.",
        },
        collectAccessibility: {
          type: "boolean",
          description:
            "Defaults to true. Set false to skip the rendered accessibility walk when only cookie/request " +
            "evidence is wanted — a context-size choice, not a faster page load.",
        },
      },
    },
  },
];

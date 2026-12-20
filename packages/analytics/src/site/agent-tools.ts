/** Only the recent raw buffer is built; this catalog makes no history or visitor-total claims. */
export const analyticsAgentToolCatalog = [{
  name: "analytics_list_recent_hits",
  purpose: "Read the site's recent raw analytics hit buffer, optionally filtered by path and summarized.",
  description: `Read the site's recent raw analytics hit buffer (newest first) to inspect recent traffic, page views, events, paths, and referrer hosts.
Use when: You want to inspect recent site hits, check popular paths or referrer hosts, or summarize device classes over the latest raw-hit window.
Don't use when: You need historical multi-day visitor totals, geographic country/region data, or visitor identity — this buffer records none of those and cannot answer long-term history queries.
Arguments: Optional limit (finite integer, default 100, clamped to 1..500), optional path (exact path match applied after reading the recent window), and optional summarize (boolean, default false).
Returns: { hits } where each hit has { occurredAt, kind, path, referrerHost, deviceClass, browserFamily, eventName }; when summarize is true, also includes summary: { hits, byPath, byReferrerHost, byDeviceClass } with top 10 paths and referrer hosts over the returned window only.
Side effects: None; read-only sink query and in-memory reduction.
Fails when: Input is not an object or limit/path/summarize has an invalid type (ToolInputError), the caller lacks analytics.read permission (ANALYTICS_FORBIDDEN, reported as a ToolInputError), or the analytics sink fails.
Keywords: recent traffic, page views, site analytics. Examples: "Show me the latest visits and popular pages on my site." / "Summarize recent traffic by path, referrer, and device."`,
  sideEffects: "none" as const,
  authorization: { permission: "analytics.read" },
  inputSchema: { type: "object", additionalProperties: false, properties: {
    limit: { type: "integer", minimum: 1, maximum: 500, clamp: true, default: 100 },
    path: { type: "string", description: "Exact path filter, applied after reading the recent window." },
    summarize: { type: "boolean", default: false },
  } },
}];

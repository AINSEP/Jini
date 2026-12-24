/** R1's namespace. Double underscore, and native ids never contain one — every wired native id
 * matches `<domain>_<verb...>` with single separators (`tool-catalog-query.ts` derives a tool's
 * catalog `source` by splitting on the FIRST `_`, which is what makes this prefix legible there
 * too: every federated tool reports source `mcp`). */
export const FEDERATED_TOOL_ID_PREFIX = "mcp__";

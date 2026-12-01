/**
 * @module features/mcp-ui/protocol
 *
 * The MCP Apps wire vocabulary lives in `@jini-ai/protocol/mcp-ui`; this module owns none of it.
 *
 * `@jini-ai/protocol/mcp-ui` owns message direction and isJsonRpcMessage's malformed-postMessage
 * guards. Duplicating those rules would create a second surface to keep in sync with a moving
 * spec, so this module owns nothing of the envelope — it adds only the constants that genuinely
 * belong to *this* package: `MCP_UI_PROTOCOL_VERSION`.
 *
 * ## What this package adds on top
 *
 * `@jini-ai/protocol/mcp-ui` deliberately models the *envelope* and nothing else — it is transport-free and
 * touches no browser globals. It therefore has no notion of:
 * - the `ui://` **resource** a tool returns to get a View rendered at all (see `resource.ts`); that
 *   half comes from mcp-ui / MCP Apps' resource conventions, not from the JSON-RPC envelope.
 * - the **HTML** a View is made of (see `surfaces/`).
 * - a **Host implementation** (see `../../react/mcp-ui/`).
 *
 * Those are this package's three additions, and they are the only additions — everything about the
 * messages crossing the boundary comes from `@jini-ai/protocol/mcp-ui`.
 */
/**
 * The MCP Apps protocol version this package's Host advertises and its generated Views request.
 * The 2026-01-26 [Stable] release — not the draft, even though `mcp-ui-apps.ts` models draft
 * additions too, because advertising a version implies supporting all of it.
 */
export const MCP_UI_PROTOCOL_VERSION = '2026-01-26';

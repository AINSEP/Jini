---
"@jini-ai/mcp": minor
---

Federated MCP tool catalogs have no count caps, so a vendor with hundreds of tools keeps every allowlisted one. Removed from `@jini-ai/mcp/federation`: the `MAX_LIST_TOOLS_PAGES` export (no replacement; `tools/list` has no page-count limit), the `maxTools` field of `FederatedMcpConnectionConfig`, and `FEDERATED_CONNECTION_DEFAULTS.maxTools`. A host that sets `maxTools` in a connection config must delete it, because TypeScript now rejects the extra property. Remote tool descriptions are no longer clipped at 600 characters; they are still control-character-stripped and prefixed with their provenance. Admission no longer emits the `connection-tool-cap-reached` refusal reason.

`tools/list` paging refuses a repeated `nextCursor` (`MCP_TOOLS_LIST_CURSOR_REPEATED`), and admission and the operator probe bound the whole drain by the connection's `connectTimeoutMs` (`MCP_TOOLS_LIST_TIMEOUT`), so a remote that hands out fresh cursors forever cannot hang boot. `McpProtocolError` gains an optional `code` carrying those two values.

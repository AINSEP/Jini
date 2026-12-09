---
"@jini-ai/mcp": patch
"@jini-ai/core": patch
---

Mount the standard MCP command handler on native Node HTTP, hide unavailable commands from search, and read scoped result pages through the existing read-only gateway. Always reserve `read_tool_result` and name it in rejected registry revisions. Keep trusted normalization notes on a private symbol until rendering and continue dropping host result-level `_meta` from MCP envelopes. Failed-batch evidence retains host fields as ordinary data.

Use `redactValue({ value }, options)` from `@jini-ai/core/redaction` as the single structural redactor for tool result keys and values. It honors `toJSON`, including for Dates, converts BigInt to strings, and safely replaces circular or unserializable values.

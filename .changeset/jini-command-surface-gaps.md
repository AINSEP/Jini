---
"@jini-ai/mcp": patch
"@jini-ai/core": patch
---

Mount the standard MCP command handler on native Node HTTP, hide unavailable commands from search, and read scoped result pages through the existing read-only gateway. Reject host commands named `read_tool_result` when paging is enabled. Keep trusted normalization notes on a private symbol until rendering so host metadata cannot supply repairs.

Use `redactValue({ value }, options)` from `@jini-ai/core/redaction` as the single structural redactor for tool result keys and values. It honors `toJSON`, including for Dates.

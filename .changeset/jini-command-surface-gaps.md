---
"@jini-ai/mcp": patch
"@jini-ai/core": patch
---

Mount the standard MCP command handler on native Node HTTP, hide unavailable commands from search, and read scoped result pages through the existing read-only gateway. Discard host-written normalization notes while retaining Jini's own repairs.

Use `redactValue` from `@jini-ai/core/redaction` to scrub JSON tool result keys and values before serialization.

---
"@jini-ai/mcp": patch
---

`external_mcp_save` accepts a changed URL while the access is `*`, and narrowing `allowedToolNames` narrows a saved write `*` with it. The tool also takes `sse` connections and treats them as hosted servers.

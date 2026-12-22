---
"@jini-ai/cms": patch
---

Saving an MCP connection with a list where a string belongs (`command`, `args`, `allowedToolNames`, `writeAllowedToolNames`) now answers 400. It used to clear the stored value and answer 200.

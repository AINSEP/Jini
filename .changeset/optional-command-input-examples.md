---
"@jini-ai/core": patch
"@jini-ai/mcp": patch
---

Fix command discovery and execution when no safe input example exists. Keep schema validation at call time and preserve quarantine for invalid host-authored examples. Expose quarantines to hosts through `CommandSurface.listUnavailableTools()`.

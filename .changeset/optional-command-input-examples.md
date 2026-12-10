---
"@jini-ai/core": patch
"@jini-ai/mcp": patch
---

Fix command discovery and execution when no input example is supplied. Keep schema validation at call time and expose unavailable commands to hosts through `CommandSurface.listUnavailableTools()`.

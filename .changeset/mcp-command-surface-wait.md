---
"@jini-ai/mcp": patch
---

Export `waitTool` (`wait_for`), and add the `includeWaitTool` option to `createCommandSurface` so a
chat built on the command surface can wait for a background job. Off by default.

---
"@jini-ai/mcp": patch
"@jini-ai/ui": patch
---

The built-in row on the external MCP page is drawn like the server rows: it uses the class names the shared stylesheet styles, and its name and badge are spaced apart. A host rule written against the old unprefixed names needs the `jini-ui-` prefix.

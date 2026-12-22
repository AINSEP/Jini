---
'@jini-ai/agent-plugins': patch
'@jini-ai/mcp': patch
---

Enabling an agent plugin now works on a connection that grants every tool ("*"). Each plugin tool's "Use when" line comes from the plugin's own description. `toolPermission` is optional, deprecated and ignored.

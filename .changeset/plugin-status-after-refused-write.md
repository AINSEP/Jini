---
"@jini-ai/admin": patch
"@jini-ai/agent-plugins": patch
---

The plugin screens read the list again after a refused enable, disable, remove or install. The server can save a change and then fail a follow-up step, which left the screen showing the old status until a manual refresh.

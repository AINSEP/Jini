---
"@jini-ai/admin": patch
"@jini-ai/agent-plugins": patch
"@jini-ai/ui": patch
---

Closing an Agent Plugin's memory dialog with unsaved text now asks before discarding it (close button, backdrop and Escape). A host that passes its own memory hook returns `dirty` to get the prompt. The preview modal no longer reacts to Escape pressed inside a dialog stacked on top of it.

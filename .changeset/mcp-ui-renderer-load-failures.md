---
'@jini-ai/ui': patch
---

When the view renderer cannot be loaded, the card now shows the reason, reports it through `onEvent`, gives up after `initializedTimeoutMs` if the load never finishes, and says to reload the page after a repeated failure. Cards no longer flash "Loading…" once the renderer is loaded.

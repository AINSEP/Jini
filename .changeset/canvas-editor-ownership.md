---
"@jini-ai/canvas": minor
"@jini-ai/ui": minor
"@jini-ai/admin": patch
"@jini-ai/cms": patch
---

Move sketch, annotation and interactive HTML editing to the opt-in Canvas package. The stock
Excalidraw and GrapesJS bindings and styles live on adapter subpaths. UI artifact rendering accepts
a host content wrapper instead of a built-in annotation overlay. Admin keeps editor composition
host-owned. Consumers of the retired UI editor paths must migrate with the coordinated release.

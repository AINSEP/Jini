---
"@jini-ai/core": patch
"@jini-ai/ui": patch
"@jini-ai/ui-kit": patch
"@jini-ai/admin": patch
---

A tab whose build was replaced is no longer reloaded automatically. The view shows the failed import and a Reload button, also for Vite's "Unable to preload CSS" error and for lazy views under a plain `KitErrorBoundary`. `tryReloadStaleChunk` is deprecated and refuses to reload a hidden page.

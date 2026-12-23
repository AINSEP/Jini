---
'@jini-ai/agentic': patch
---

`resolvePageNavigation` no longer adds the screen path's own query string (such as `?tab=`) to an entity route on a different path. It is still kept when the entity opens on the screen's own path, and when opening the screen itself. A host that relied on the old behaviour must return those values from its entity lookup's `query` (and list them in `allowedQueryParams`).

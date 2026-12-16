---
"@jini-ai/daemon": minor
"@jini-ai/server": minor
---

Screenshots in tool results can leave the run's events. Pass `lifecycle.toolResultMedia: { store }` (an `ObjectStore`), and `RunLifecycle.emit` saves each large inline image to the store and logs, streams and returns a small `{type:'image', mimeType, url, byteLength}` reference in its place. The new `GET /api/runs/:runId/media/:mediaId` route serves the saved bytes. Without the option nothing changes. When a run's event log goes over its byte budget it still drops inline images, but keeps these references.

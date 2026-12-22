---
"@jini-ai/http-kit": patch
---

`registerBrowserObservabilityRoute` now replies `{ accepted, receipts }`. `receipts` holds one `{ ingressId, errorId }` per stored browser error, in batch order; `errorId` is passed to `reportError` as `context.incidentId`.

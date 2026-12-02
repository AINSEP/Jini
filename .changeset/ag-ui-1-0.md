---
"@jini-ai/chat": minor
---

Make AG-UI the default chat transport and ship `@ag-ui/core` exactly 1.0.4 as a regular dependency. The gen-ui stream remains an explicit, deprecated migration option for one release. Validators now load from `@ag-ui/core/schemas` (which needs `zod` 3.25.18+ or 4.x beside it); the main entry is zod-free. Extra wire fields on tool events are read as passthrough fields, as before.

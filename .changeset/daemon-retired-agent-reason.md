---
'@jini-ai/daemon': patch
---

`GET /api/agents` and the rescan now send a retired runtime when its row has a `retiredReason`, so the
picker can list it with that explanation. Retired runtimes without a reason are still left out.

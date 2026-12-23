---
"@jini-ai/daemon": patch
---

For note stores without `createEntry`, `POST /api/memory` now runs one create at a time per store, so two creates of the same name no longer both succeed. It also refuses to write to an ID that the store's index lists but the store cannot read.

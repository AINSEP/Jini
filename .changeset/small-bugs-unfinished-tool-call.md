---
"@jini-ai/chat": patch
---

A tool call with no result is no longer reported as done after a successful run. `deriveToolStatus` returns `unknown` for it, matching the card's "Outcome unknown" badge; after a run that did not succeed it still reads as interrupted.

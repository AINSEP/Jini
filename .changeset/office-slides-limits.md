---
"@jini-ai/office": patch
---

Hosts can now limit slides. `createDeckStore` and `openSlideDecks` take `maxSlides`, `createSlideRenderer` takes `maxExportBytes`, and `pointsFrom` takes `{ maxRows }`. Each error names the limit and the actual number. There is no limit unless a host sets one.

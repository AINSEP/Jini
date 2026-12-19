---
"@jini-ai/canvas": minor
---

HTML component writes now require source analysis. Hosts can migrate by passing
`analyze: createSourceAnalysis()` from `@jini-ai/canvas/adapters/parse5` alongside
their existing `scan` in `createCanvasHtmlPort`. Scan-only hosts still support text
components. HTML slots now use decoded names and parser source ranges, reject
ambiguous markup, and keep surrounding bytes intact when applying property values.

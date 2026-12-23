---
'@jini-ai/observability': minor
'@jini-ai/core': minor
---

The observability page shows processor use over time, an Export tab with how the last send went, and a
button that clears recorded data after the `confirm` slot says yes. `mountObservabilityRoutes` takes
`exportStatus`, and `createObservabilityClient` takes `clear` and `exportStatus`, both off unless set.
`ObservabilityTabId` gains `'export'`.

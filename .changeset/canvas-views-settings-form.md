---
'@jini-ai/canvas': minor
---

The page editor's component settings are now fields drawn from the component's schema, replacing the "Properties JSON"
box. Apply changes only what the person touched. Properties that accept `{ path }` offer the page's data, or the
host's own `dataOptions`. New: `CanvasNodeSettings`, `canvasPropsSchema`, and the `dataOptions`, `schemaFor` and
`onDraftChange` editor ports.

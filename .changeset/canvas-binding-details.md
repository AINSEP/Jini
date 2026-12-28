---
'@jini-ai/canvas': patch
---

The data binding picker can edit a binding's refresh, selector and arguments: give `SchemaBindingPort` an `update` (and optionally `detailsSchema`), or give `CanvasNodeSettings` / `CanvasEditor` a `bindingDetails` host port, whose `write` runs on Apply.

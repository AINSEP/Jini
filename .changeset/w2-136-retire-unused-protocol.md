---
"@jini-ai/protocol": minor
"@jini-ai/plugins": minor
---

Retire the unused A2UI flat tree walker, action predicates, catalog lookup wrappers,
protocol response/error and leaf A2UI types, and interpreter surface-list method.
Use the interpreter's injected clock for action timestamps instead of a per-action override.
Remove the unused plugin catalog side-effect alias and inherit Core's risk vocabulary.

Existing message schemas, parser diagnostics, renderer behavior, and approval exports remain.
See development/cut-log/w2-136.md for the full removal inventory and restoration paths.

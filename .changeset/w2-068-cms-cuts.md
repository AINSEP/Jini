---
"@jini-ai/cms": minor
---

Retire unused navigation command, hook, assistant-catalog and menu-repoint types. Move the public renderer’s JSON readers (`str`, `arr`, `obj`) to `@jini-ai/cms/core/value-readers`; `isObject` remains at its existing subpath. Existing Tovu imports are preserved.

Consolidate media contracts, navigation events and displacement bookkeeping, and simplify private media/menu tool builders. See development/cut-log/w2-068.md for the removed surfaces and restoration references.

---
"@jini-ai/observability": patch
"@jini-ai/core": patch
"@jini-ai/provider-plugins": patch
---

One error now has one group id, saved or exported. The rule moved to `@jini-ai/core/errors/group`, and export
uses it with the app's `appRoot` and `minifiedOrigins`. Exported group ids are now 32 characters and differ from
those sent before. `ImportedCrash` has a new optional `groupId`.

Root: the store and export each hashed their own facts.

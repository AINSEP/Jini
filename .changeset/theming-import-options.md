---
"@jini-ai/theming": minor
---

`createAppearance` takes `maxImportedThemes`, `uniqueThemeNames`, `keepModeUnset` and `lock`, and the service has `migrateMode`. Stored themes are no longer cut off or renamed on read: themes over the import limit and names over 60 characters are kept, ids with `_` or capitals are accepted, and fonts stored as `0.woff2` are read like `fonts/0.woff2`.

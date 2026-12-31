---
"@jini-ai/cms": patch
---

The media cleanup pass looks rows up by content hash. `MediaRepoPort` gains two optional methods,
`listBySha256` and `listPage`, so a store that caps its whole listing can still run cleanup. Repos
that implement neither behave as before.

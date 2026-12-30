---
"@jini-ai/integrations": patch
"@jini-ai/platform": patch
---

`typescript` is no longer listed as an optional peer of `integrations`, nor `tsx` of `platform`, so packagers that copy optional libraries leave them out. Nothing to add: the source check in `./webhooks/site/seal-aad-invariant` takes the TypeScript module from the caller, and `tsx` is used only when `platform` runs from its own TypeScript source.

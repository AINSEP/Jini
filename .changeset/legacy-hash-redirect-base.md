---
"@jini-ai/admin": patch
---

`redirectLegacyHashUrl` accepts an optional `{ base }`, so a host mounted at the site root (`base: ""`) gets `/#/dashboard` rewritten to `/dashboard`. Without it the base stays `/admin`.

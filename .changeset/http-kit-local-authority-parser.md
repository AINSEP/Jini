---
"@jini-ai/http-kit": minor
---

Remove the unused `normalizeLocalAuthority` export. The local daemon request guard still validates the full Host authority, including the port.

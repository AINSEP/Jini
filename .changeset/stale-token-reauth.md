---
"@jini-ai/core": patch
"@jini-ai/integrations": patch
---

A late 401 from a call still using an old token no longer erases the token stored by a later
reconnect. `reportAuthFailure` takes an optional `failedAccessToken`; hosts should pass the token the
refused call used.

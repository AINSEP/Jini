---
"@jini-ai/oauth": patch
---

A server whose metadata omits `grant_types_supported` is read as supporting `authorization_code` and `implicit`, as RFC 8414 says, so sign-in no longer reports that no grant is offered. An empty list is unchanged.

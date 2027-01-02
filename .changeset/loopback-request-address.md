---
"@jini-ai/core": minor
"@jini-ai/observability": patch
"@jini-ai/http-kit": patch
---

A page's failed call to this computer is recorded with its host and port instead of as an unknown host. The batch check parses the address before masking it, keeps loopback hosts, and drops user info, path and query. Other addresses are masked as before. Core exports `redactOutboundUrl` and `redactOutboundError`.

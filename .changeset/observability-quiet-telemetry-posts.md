---
"@jini-ai/core": patch
"@jini-ai/http-kit": patch
"@jini-ai/observability": patch
"@jini-ai/provider-plugins": patch
---

A page's own telemetry posts no longer fill the trace file. A successful post to the telemetry ingress that takes 50 ms or less leaves no request row and is not exported. A failed or slow one is still recorded. The ingress marks its own answer with the `x-jini-quiet-request` response header, so this works wherever a host mounts it, as long as the host passes response headers on.

---
"@jini-ai/core": minor
"@jini-ai/observability": minor
"@jini-ai/provider-plugins": patch
---

Observability routes and reads: only known query error codes are answered as bad requests; `origin` is
required with `ingest`; a request event keeps no query string; the refused-batch code is
`observability_invalid_batch`; store options take `homeDir`, `appRoot` and `exactSecrets`; job totals
say when the backlog is truncated; start-up steps filter by role and launch; and a store that samples
memory by itself is not sampled a second time.

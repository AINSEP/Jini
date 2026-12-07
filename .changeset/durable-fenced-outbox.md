---
'@jini-ai/infra': minor
'@jini-ai/db': minor
---

Add a durable fenced outbox over the database kernel, explicit caller-transaction enqueue, read-back reconciliation, cancellation, leased deferral, and opt-in idempotent retries and worker transition observation.
Expose an owned kernel transaction helper so workers can refuse uncommitted host transactions. Preserve unresolved sends across retries and allow reconciliation to paginate past unknown rows.

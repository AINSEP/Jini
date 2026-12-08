---
"@jini-ai/infra": patch
---

Derive fenced SQL outbox digests from the persisted event. Compare stored events on replay, including rows written with the older caller-supplied digests.

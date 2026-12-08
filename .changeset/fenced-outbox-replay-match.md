---
"@jini-ai/infra": patch
---

Reject a fenced SQL outbox replay when the stored operation or payload differs, even if the caller reuses the original request digest.

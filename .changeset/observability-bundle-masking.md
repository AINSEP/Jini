---
"@jini-ai/observability": patch
---

Support-bundle files are masked with core's masking function, so a bundle now also hides email addresses, phone
numbers and IP addresses. `redactText`, `redactJsonText` and `redactJsonValue` are unchanged.

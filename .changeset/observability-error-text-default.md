---
'@jini-ai/observability': patch
'@jini-ai/provider-plugins': patch
'@jini-ai/core': patch
---

Errors now keep their masked message and stack unless the host asks for `errorText: 'type'`.
`capture` governs prompt, reply and tool text only, so a `metadata` or `off` capture no longer drops
what went wrong. Secrets, contacts and home folders are still masked. A host that relied on
`metadata` capture to leave messages out must now set `errorText: 'type'`.

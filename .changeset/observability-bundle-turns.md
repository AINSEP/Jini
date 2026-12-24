---
"@jini-ai/core": patch
"@jini-ai/observability": patch
---

A large log in a support bundle no longer holds the app while it is masked: the file is masked in
windows, with the event loop given a turn between them, and the output is unchanged. A whole JSON
document is still masked in one go, because masking by field name needs it parsed.
`@jini-ai/core/redaction` adds `redactSecretsInTurns`; the caller supplies its `turn`.

---
"@jini-ai/observability": patch
"@jini-ai/chat": patch
---

Chat text redaction masks long letters-only and hyphenated values again after `password:`, and after `session:`, `token:`, `key:` and `secret:` when they stand alone. Short ordinary words stay readable. Log, error and export redaction are unchanged.

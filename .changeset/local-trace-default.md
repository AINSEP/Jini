---
"@jini-ai/core": patch
"@jini-ai/provider-plugins": patch
---

Local SQLite traces now keep metadata by default, including in development. To keep masked prompt, response and tool text, pass `capture: 'full'` to openAppTrace, openDefaultLocalTrace or the direct store, or set capture to full in the SQLite provider settings for each sink. Existing rows are unchanged. Error text still defaults to redacted independently.

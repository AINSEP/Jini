---
"@jini-ai/observability": patch
---

Masking secrets in long text is faster again: rules for values inside brackets are skipped when the text has none, and rule patterns are built once instead of on every call. What is masked does not change.

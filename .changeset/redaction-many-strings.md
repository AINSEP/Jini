---
"@jini-ai/core": patch
---

Redacting many short strings is much faster: each rule is compiled once and checked before it walks
the matches, and rules that need a `:`, `=` or `@` are skipped for text without one. What is masked
does not change.

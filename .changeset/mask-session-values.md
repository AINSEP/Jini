---
"@jini-ai/observability": patch
---

Better masking of session values. A name that is `session` or ends in `session` (including `_session` and `-session`), followed by `=` or `:`, now has its value masked, quoted or not and whatever its length. This applies to the page message redactor, which keeps the name and separator readable, and to the shared secret-only rules. Prose written as `session: word` is masked too.

---
"@jini-ai/cms": patch
---

Taxonomy tools now tell the assistant why a change was refused (for example a term that was not found)
instead of reporting an internal error. A term merge is refused when the target is not a live term of the
same taxonomy. `buildMergeTermHooks` accepts an optional `transaction` so the merge's writes commit or roll
back together; pass the taxonomy repository's `transaction` to turn this on.

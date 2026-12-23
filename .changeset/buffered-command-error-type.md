---
"@jini-ai/platform": patch
---

The `error` of an `execFileBuffered` result now types `code`, `killed` and `signal`, which Node already sets on it, so callers no longer cast to read why a command failed.

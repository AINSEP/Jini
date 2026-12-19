---
"@jini-ai/core": patch
---

Rank the in-memory tool catalog with BM25-style IDF per unique query term, so a term common to most ids no longer outranks a rare term in a description.

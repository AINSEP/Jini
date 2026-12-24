---
"@jini-ai/provider-plugins": patch
---

Save reports and protect linked SQLite evidence in one transaction. Small traces are masked exactly. Larger traces stay hidden from reads while maintenance clears their stored text. Later writes keep the same protection across processes and restarts.

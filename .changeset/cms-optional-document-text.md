---
'@jini-ai/cms': minor
---

`mammoth` and `unpdf` are now optional peers. Apps that use the Word or PDF text extractors
(`@jini-ai/cms/media/plugins/document-text/mammoth` and `.../unpdf`) must add the matching package
themselves; without it extraction fails with `extraction unavailable — install <package>`.

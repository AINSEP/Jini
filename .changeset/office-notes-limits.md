---
'@jini-ai/office': patch
---

`createNotes` takes optional `limits`: `title`, `body` (also checked on append), `tags`, `tagLength`, `links` and `results` (list, search and backlinks; a cut search result says `truncated: true`). A refused write names the limit and the actual number. There is no limit by default.

---
"@jini-ai/cms": patch
"@jini-ai/admin": minor
---

Return a content hash when reading or saving a theme file. Hosts can supply the file reader on save to reject changes to a newer or removed file. The theme file editor keeps conflicting drafts until the editor chooses to reload.

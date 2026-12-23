---
"@jini-ai/user-management": patch
"@jini-ai/core": patch
"@jini-ai/cms": patch
---

Purging a user now removes the frozen permission snapshot policies that belonged to that user's API keys.
The Members screen can load members past the first page with "Load more".
Finishing a newsletter send no longer overwrites a pause, and deprecating, reactivating or tombstoning a
content type now reports a version conflict when another edit committed first.

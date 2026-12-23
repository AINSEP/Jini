---
"@jini-ai/platform": patch
"@jini-ai/cms": patch
"@jini-ai/devops": patch
---

A media file is no longer left half written when a write fails, for example on a full disk, and replacing a file can no longer destroy the old one. Backups skip the temporary files used while writing.

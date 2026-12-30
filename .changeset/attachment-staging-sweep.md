---
"@jini-ai/agent-runtime": minor
"@jini-ai/server": patch
---

Attachment folders left in the temp directory by a killed process are now removed: at local daemon startup and on the first staging into a directory. A folder is removed only when this module created it on this host, its owner process has exited, it belongs to the current user and it is at least a day old. Links are never followed. Folders created by earlier releases carry no owner and are left in place. New export: `sweepStaleCliAttachments`.

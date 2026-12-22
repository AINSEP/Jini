---
"@jini-ai/daemon": patch
---

Keep accepting chat uploads when the attachment folder is removed while the daemon is running. The record folder is created again, private to the user, instead of every upload failing with a 500 until a restart.

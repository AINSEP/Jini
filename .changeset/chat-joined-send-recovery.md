---
'@jini-ai/chat': patch
---

A stored queue no longer offers messages for a second send after they went out as one joined message and the storage cleanup failed. Recovery now reads the accepted input receipts in the transcript.

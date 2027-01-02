---
"@jini-ai/file-processor": patch
"@jini-ai/cms": patch
---

Read large Word documents that used to stop with a memory limit error. The Word text worker may now use 512 MB of heap instead of 96 MB. Its 12-second deadline and size limits are unchanged.

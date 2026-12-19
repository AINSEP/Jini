---
"@jini-ai/cms": patch
"@jini-ai/agent-plugins": patch
---

Local video preview and transcode no longer require the nice executable. The runner lowers priority when the host allows it and can stream stdout without buffering it. Existing bounded capture is unchanged.

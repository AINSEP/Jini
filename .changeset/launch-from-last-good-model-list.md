---
'@jini-ai/agent-runtime': patch
---

An OpenCode launch with a chosen model no longer waits for a new model list when the cached one has expired. The model is checked against the last good list while the refresh runs in the background; a model that list does not have still gets one current check before it is refused.

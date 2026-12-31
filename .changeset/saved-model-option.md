---
"@jini-ai/core": minor
"@jini-ai/agent-runtime": minor
"@jini-ai/daemon": minor
"@jini-ai/server": minor
"@jini-ai/cms": patch
---

A definition can set `keepsSavedModel` to keep a saved model id while offering no free-text entry. It is
reported by detection, the inventory and the daemon's agent list, and replaces a check on one agent's id.

`validateRuntimeSelection` takes an optional `savedModelId`. With a live list, a newly chosen id that is
not on it is refused and the saved one stays valid; the CMS selection write passes it.

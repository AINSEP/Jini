---
"@jini-ai/agent-plugins": patch
"@jini-ai/cms": patch
---

An install is refused with `IDENTITY_UNVERIFIABLE` (and retried first) when an installed plugin cannot be read, instead of leaving it out of the duplicate-id check. Uninstall, superseded-revision pruning and update recovery now take the workspace identity lock before the plugin lock, so they cannot change packages while an install is checking them.

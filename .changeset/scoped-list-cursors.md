---
"@jini-ai/core": patch
"@jini-ai/cms": patch
"@jini-ai/daemon": patch
"@jini-ai/db": patch
"@jini-ai/rn-app-modules": patch
"@jini-ai/user-management": patch
---

Tag new pagination cursors for the list that issued them and reject cursors tagged for another list. Existing untagged cursors can still resume pagination during an upgrade.

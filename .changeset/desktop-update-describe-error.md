---
"@jini-ai/desktop-host": patch
---

The `shell/auto-update-controller` wrapper accepts `describeErrorForLog` and passes it to the
controller, as the inner controller already allowed.

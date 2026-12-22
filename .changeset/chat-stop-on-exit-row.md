---
"@jini-ai/chat": minor
---

`ChatSettingsDialog` takes an optional `stopOnExit` port (`ChatStopOnExitPort`) and shows "Stop AI
chat when you exit chat assistant" under "Agent behavior", off unless the port says `on: true`. The
host saves the value and calls `composerHandle.current.stopRun()` when its chat assistant closes.

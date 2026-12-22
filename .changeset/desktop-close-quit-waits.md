---
"@jini-ai/desktop-host": patch
---

`createElectronDesktopHost` takes optional `beforeClose` and `beforeQuit` waits: a window stays
open until the host has saved, and a quit waits for windows and then services. Each wait has a
deadline and reports a `ShutdownWaitError` code before proceeding. Nothing changes without them.

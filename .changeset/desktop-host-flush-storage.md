---
"@jini-ai/desktop-host": minor
---

Save window storage before quit. `createElectronDesktopHost` flushes the sessions of the windows it
opened when the app's `onWillQuit` port is bound, and `@jini-ai/desktop-host/shutdown` adds
`createStorageFlush` for hosts that open sessions themselves.

# Notification delivery

Import `@jini-ai/agent-plugins/scheduler/notify/core` and compose it with the host’s routine service, ledger and channels. Call `start` before waking the routine engine, `refresh` after edits or clock changes, and await `suspend` before suspend or quit.

On a macOS build runner, run `node-gyp rebuild --directory notify/native --arch arm64` and stage the resulting `build/Release/scheduler-notify.node` under `notify/prebuilds/darwin-arm64/`. Repeat with `--arch x64` and stage under `notify/prebuilds/darwin-x64/`. Unpack the native files from the Electron archive and sign them with the app. The N-API addon uses the app bundle’s identity and requires macOS 13 for the login-item API.

The host owns startup and login-item UI. Register the main app via `setLoginItem` and use `isMacOSBackgroundLaunch` before creating a window. Connect suspend, wake and quit with `bindMacOSNotificationLifecycle` and keep the background process’s routine lease active.

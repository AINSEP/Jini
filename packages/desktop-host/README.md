# `@jini-ai/desktop-host`

Shared desktop ports for a single-instance lock, main-window lifecycle and local directory
operations, with separate Electron and Tauri assemblies. The root also provides the renderer bridge,
configuration, standalone sidecar launch, typed render errors and deadlines. Electron's independent
capture factory supplies bounded native URL capture through a host-owned session pool.

## Install

```sh
npm install @jini-ai/desktop-host
```

No peer dependencies, and — importantly — **no dependency on `electron` or `@tauri-apps/api`**. Both
assemblies take object-argument bindings for their native surfaces as injected objects (`ElectronAppLike`,
`ElectronBrowserWindowFactory`, `TauriWindowFactory`, …), so this package installs and typechecks with
neither framework present, and the whole shell is testable without launching one. `@jini-ai/core` is a
regular dependency, for the DI tokens.

## What you get

**The port set** — `DesktopHostPorts` contains `singleInstance`, `windowLifecycle` and `shell`.
`DesktopHost` exposes `{ ports }`. Their types and tokens are `SingleInstanceLockPort` /
`SingleInstanceLockToken`, `WindowLifecyclePort` / `WindowLifecycleToken`, and `ShellPort` /
`ShellToken`.

**Standalone utilities** — `createNodeSidecarLauncher({})`, `appendSidecarLifecycleLog`,
`claimSingleInstanceLock` / `createSingleInstanceLockPort`, `withMainWindowTracking`,
`loadHostConfigFile<T>(...)`, `RenderServiceError` and `withRenderTimeout`.

**The host bridge** — the `window.__jini__` contract a renderer uses to detect and call its host:
`JINI_HOST_GLOBAL`, `JINI_HOST_VERSION`, `JINI_HOST_CLIENT_TYPES`, `JiniHostBridge`,
`isJiniHostBridge`, `getJiniHost`, `isJiniHostAvailable`, `detectJiniHostClientType` (returns
`'web'` when there is no host), `openHostExternalUrl`, `openHostPath`, and
`checkJiniHostUpdaterAvailability`.

**Windows integration** — `syncWindowsUninstallDisplayVersion`,
`windowsUninstallRegistryQueryArgs`, `windowsUninstallDisplayVersionRegistryArgs`.

**`./electron`** — `createElectronDesktopHost(surfaces, overrides?)`, independent lock/window/shell
factories, and `createElectronRenderService({ createBrowserWindow, capturePool })` for URL capture.
Create one `createElectronUrlCapturePool({})` per host process and inject it into every capture
service. Electron test fixtures live under `src/electron/__tests__` and are excluded from publication.
Bind `app.onWillQuit` (and keep the native session's `flushStorageData`) so window storage is saved
before quit. Hosts that open sessions elsewhere add them to `createStorageFlush` from `./shutdown`.

**`./tauri`** — `createTauriDesktopHost`, per-port factories, standalone sidecar launching and fakes.
Recent directories explicitly reject with `NotImplementedError` because Tauri has no equivalent API.

`createElectronDesktopHost` also takes two optional waits, as its second argument. `beforeClose`
keeps an app window open until the host has saved; `beforeQuit` holds the quit until services have
stopped, after every `beforeClose`. Each has a deadline (10 s and 15 s by default); a failure or an
overrun reports a `ShutdownWaitError` with a `code` and proceeds. They need `app.onBeforeQuit`;
`beforeClose` also needs `app.onBeforeQuitForUpdate` and `onClose` on the windows. An update install
and a crashed renderer are never held, so save before asking the updater to install. If that install fails, closes stay unheld until the app
restarts. Once a quit has finished its waits, closes are no longer held either, even if a page's
`beforeunload` then aborts the quit.

## Argument convention

Public functions and constructors take a required-arguments object, followed by an optional-arguments object when needed. Functions with only optional values receive `{}` first. Port methods use the same convention. Retired surfaces have no compatibility overloads. Native Electron/Tauri modules must be bound to the exported object-argument interfaces before injection. Event callbacks deliver payloads in the object shapes documented by those interfaces.

See [API-CONVENTION.md](./API-CONVENTION.md) for the full before/after inventory and consumer ledger.

## Usage

```ts
import { createElectronDesktopHost } from '@jini-ai/desktop-host/electron';
// Supply object-argument bindings around native Electron operations. See the
// exported Electron* interfaces for each binding's full contract.
const host = createElectronDesktopHost(electronPorts);

if (!host.ports.singleInstance.claim({ onSecondInstance: () => host.ports.windowLifecycle.showMainWindow() })) {
  electronPorts.app.quit();
}

const window = await host.ports.windowLifecycle.createWindow({ url: 'https://example.test/' }, { width: 1024 });
```

In the renderer, detect and call the host without importing any Electron code:

```ts
import { detectJiniHostClientType, openHostExternalUrl } from '@jini-ai/desktop-host';

if (detectJiniHostClientType({}) !== 'web') {
  await openHostExternalUrl({ url: 'https://example.com' });
}
```

Read `DesktopHostPorts` and each port interface in `src/` for the full method sets and option shapes
before calling through. The ports are small: `SingleInstanceLockPort` is just `claim`,
`WindowLifecyclePort` is `createWindow` / `getMainWindow` / `showMainWindow`, and
`ShellPort` supplies directory checks, recent locations and folder selection.

### Driving pages from a trusted renderer

The standard DOM driver runs unchanged in an Electron renderer. Bind it there with
`createRendererPagePort({ root, pages }, { navigation })` from `@jini-ai/agentic/dom`, where
`root` is the mounted application subtree and `pages` is the existing `page.navigate` map.
Omit `navigation` when the host has not wired `navigation.list`, `navigation.open` and
`page.context`. Pass the result as the frontend session bridge's `page` port, or use its exact
capability IDs and `execute` function in the host's authenticated tool relay.

Keep the driver in the same renderer realm as `root` so native element checks work. The adapter
needs no desktop SDK import, preload privilege or `webContents.executeJavaScript`. It uses the
same published handles and guarded executor as a web host.

## Entry points

| subpath | what's behind it | extra dep it pulls in |
|---|---|---|
| `.` | The three assembled ports + DI tokens, standalone sidecar launcher, config, Windows registry helpers, deadlines and the `window.__jini__` bridge. | none |
| `./bridge` | The renderer-safe `window.__jini__` bridge alone (`getJiniHost`, `openHostExternalUrl`, ...): no `node:` built-in and no relative import, so a renderer bundle does not pull the sidecar or registry modules the root entry re-exports. | none |
| `./app-version` | Framework-free `useSyncExternalStore`-shaped controllers for a window's version brand (`createAppVersionLoader`) and its "check for updates" action (`createUpdateCheck`). The main-process half is `registerAppVersionBridge` under `./electron`. | none |
| `./electron` | Electron assembly, per-port factories and native URL capture. | none — `electron` is injected, not imported |
| `./tauri` | Tauri assembly, per-port factories and fakes; recent directories are unsupported. | none — the Tauri API is injected, not imported |
| `./shutdown` | Pending teardown tracking, quit/drain decisions, signal routing and storage flush before quit. | none |
| `./electron/navigation-policy` | Window/renderer origin boundaries and guest admission. | none |
| `./electron/updates` | Updater policy/controller, the manual "Check for updates" (`createUpdateCheckNow`) and file-backed multi-instance presence. | none |
| `./electron/preferences` | JSON preference reads/writes through an injected durable-file port, bounded/choice values, save-before-apply native checkbox and radio items with in-place refresh, and a trusted preference IPC pair. | none |
| `./node-toolchain` | Node/npm/npx shims and caller-named environment variables. | none |
| `./electron/usability` | Find, zoom, spelling menus and remembered bounds through host ports. | none |


## What's swappable

Each assembled port has an interface and DI token. The assembly's second argument accepts
`Partial<DesktopHostPorts>` overrides, and its native surfaces are injected structural interfaces.
URL capture independently takes an injected window factory and the process-wide lease pool.
The `window.__jini__` bridge keeps its host/renderer wire contract.

## Runtime

`jini.runtime: "desktop"` — Node built-ins (`node:fs`, `node:child_process`, `node:path`) in the host
half; the bridge helpers are the exception and read only `globalThis`, so they run in a renderer.
ESM only — ships `"type": "module"` with no CommonJS `require` build. Electron's main process must be
configured for ESM to import it.

## Provenance

See the archived provenance ledger for per-file provenance and scope decisions. Apache-2.0,
inherited from Open Design — see the repo `NOTICE`.

## Desktop policies and voice

Channels, labels, paths, messages and persistence keys remain host-owned.
Find and zoom renderer hooks stay host-owned. Microphone capture and speech IPC,
preload binding, and macOS helper compilation now live in [`@jini-ai/voice`](../voice/README.md).


## Microphone permission

Electron grants every permission request, camera included, when a session has no handler.
`installMicrophonePermissions` allows `media` for audio only, from the app's own main frame only:

```ts
import { installMicrophonePermissions } from '@jini-ai/desktop-host/electron';

installMicrophonePermissions({
  session: window.webContents.session,
  isTrustedFrame: ({ frameUrl }) => new URL(frameUrl).origin === appOrigin,
});
```

Camera, subframes and other origins are refused for `media`. Every other permission keeps
Electron's default, allow. Electron holds one handler of each kind per session, so a host with its
own rules passes them as the second argument, `{ requestHandler, checkHandler }`, rather than
setting them on the session; they are called for everything except `media`. Call it once for each
session that shows the app.

## Automatic desktop updates for a settings row

Use `setupDesktopUpdates` once in main after Electron is ready. It starts background checks and downloads, installs only on click, and registers the settings IPC handlers. Existing controller callers keep their normal quit behavior unless they pass `installPolicy: 'click-only'`. Don't run two controllers for the same updater.

This example uses `electron-updater`, `octokit` and `@jini-ai/core`. Replace the repository, tag prefix and page URL. Each public release such as `desktop-v2.1.0` needs the native updater metadata and referenced assets together under that tag. Omit `source` for a dedicated feed already configured in the updater.

```ts
import { app, ipcMain, type BrowserWindow } from 'electron';
import electronUpdater from 'electron-updater';
import { Octokit } from 'octokit';
import { redactSecrets } from '@jini-ai/core';
import { createInstancePresence, presenceDirPath } from '@jini-ai/desktop-host/shell/instance-presence';
import { setupDesktopUpdates, createRepositoryReleaseSource } from '@jini-ai/desktop-host/electron/updates';

export function startUpdates(window: () => BrowserWindow | null, busy: () => boolean) {
  const native = electronUpdater.autoUpdater;
  const github = new Octokit();
  const owner = 'example', repo = 'releases';
  const source = createRepositoryReleaseSource({
    tagPrefix: 'desktop-v',
    listReleases: () => github.paginate(github.rest.repos.listReleases, { owner, repo, per_page: 100 }),
    useRelease: ({ tag }) => native.setFeedURL({
      provider: 'generic',
      url: `https://github.com/${owner}/${repo}/releases/download/${encodeURIComponent(tag)}/`,
    }),
  });
  const supported = app.isPackaged && !process.windowsStore && ['win32', 'darwin'].includes(process.platform);
  const directory = presenceDirPath({ userDataDir: app.getPath('userData') });
  const updates = setupDesktopUpdates({
    ipcMain, window, isAllowedUrl: ({ url }) => url === 'app://shell/index.html',
    updater: supported ? native : null,
    host: {
      platform: process.platform, pid: process.pid, presence: createInstancePresence({ directory }),
      quit: () => app.quit(), log: ({ message }) => console.info(message),
    },
    describeFailure: ({ error }) => redactSecrets({ input: error instanceof Error ? error.message : String(error) }),
    othersOpen: ({ count }) => `Close the other running copies (${count}) and try again.`,
  }, { source, beforeRestart: () => busy() ? 'Work is still running. Try again when it finishes.' : null });
  app.on('before-quit', event => { if (updates.beforeFinalQuit()) event.preventDefault(); });
  app.once('will-quit', updates.willQuit);
}
```

Call `startUpdates(() => mainWindow, hasRunningJobs)` before opening the window. If shutdown already drains work, put the final-quit check after that drain in its existing handler. A reason from the synchronous restart check keeps the download for retry. The source chooses the highest matching semantic version. Its second argument accepts `includeDrafts` and `includePrereleases` independently. The repository client and feed must also support the selected releases.

In preload, add the updater to the existing host object before exposing it once. Bundle the preload for your Electron environment.

```ts
import { contextBridge, ipcRenderer } from 'electron';
import { JINI_HOST_GLOBAL, type JiniHostBridge } from '@jini-ai/desktop-host/bridge';
import { createUpdatePreload } from '@jini-ai/desktop-host/app-version';

export function exposeHost(host: JiniHostBridge) {
  contextBridge.exposeInMainWorld(JINI_HOST_GLOBAL, { ...host, updater: createUpdatePreload({ ipcRenderer }) });
}
```

In the renderer, create one store for the settings lifetime. Use `row.subscribe` and `row.getSnapshot` with your existing view, then call `row.dispose()` on teardown.

```ts
import { getJiniHost } from '@jini-ai/desktop-host/bridge';
import { createUpdateRow } from '@jini-ai/desktop-host/app-version';

const row = createUpdateRow({ updater: getJiniHost({})?.updater });
```

Bind `row.check` for `idle`, `up-to-date` or `failed`, `row.download` for `available`, and `row.install` for `ready` or `waiting`. Display `version` when present, `percent` while downloading and `reason` on failure or deferral. No action is needed for `checking`, `downloading`, `installing` or `unsupported`.

## Native updater and navigation callbacks

`./electron/updates` accepts the structural native electron-updater surface directly: `on(event, listener)` and `quitAndInstall(isSilent?, isForceRunAfter?)`. Native methods are called on the injected updater, preserving its receiver. Controllers take a core `Clock` in `clock`; effects remain required. Timer, timing and message overrides go in the second options object:

Pass `describeErrorForLog` in the same options object to reuse the host's redacting formatter for background update diagnostics. The formatter receives the original failure. The default prints the error class.

```ts
import { createSystemClock } from '@jini-ai/platform/system';
import { createAutoUpdateController } from '@jini-ai/desktop-host/electron/updates';

const controller = createAutoUpdateController({
  updater, platform, pid, presence, clock: createSystemClock(),
  promptUpdateReady, explainOthersOpen, quit, log,
}, { timing: { firstCheckDelayMs: 30_000 } });
```

The default Node timer adapter is also exported as `createNodeUpdateTimers()`. Default timing is 30 seconds before the first check, 15-minute ticks, four-hour checks, 45-minute stale presence and a two-minute install fallback. Partial timing overrides inherit the other values. `defaultUpdateMessages` is the single exported controller copy object; a host can replace it as a whole through `options.messages`.

`./electron/navigation-policy` accepts raw `webContents`, including `setWindowOpenHandler(handler)`,
`will-navigate`, `will-frame-navigate` and `will-redirect`.

`NavigableContents` still accepts native and legacy object navigation registrations. Popup-only
contents receive a callable handler that also supports the old `{ handler }` destructuring ABI.

## Wiring

Window navigation, guest admission and remembered bounds have one implementation each, under
`./electron/navigation-policy` and `./electron/usability`; there are no `./shell/*` wrappers for them,
except `./shell/find-menu`, which only adapts Electron's positional window shape to `./electron/usability`'s Find menu.
`./shell/guest-navigation` builds on the same navigation-policy API.

App and renderer policies open external HTTP(S) popups and main-frame navigations in the default
browser via `openExternal` by default. Set `externalNavigation: 'deny'` to block those requests
without opening the browser. By default, preview frames can navigate and redirect across origins.
Deny mode applies the window's URL restrictions to subframes too. Both modes allow
`about:blank` and `about:srcdoc` in subframes. Subframes never trigger browser handoff.
During development, pass `devServerOrigin` to allow one exact HTTP(S) origin, including its scheme
and port. The allowance defaults to off.

- **Needs injected:** `openExternal` for browser handoff, the app origin or renderer file URL, an `isSupervisedGuestUrl` /
  `isAllowedSource` predicate, the guest `preloadPath`, and for bounds a `BoundsStorePort`
  (`read`/`write` keyed by path), the bounds file name and a `joinPath`.
- **Provides:** popup/navigation/redirect boundaries, the sender check `isShellPageUrl`
  (attach-mode origin as the second argument), guest preference hardening that throws the
  missing-preload diagnostic, and bounds read/validate/write with the on-screen check.
- **Never imports:** `electron`, `node:fs` or host paths; the host owns storage and file location.

```ts
import { installAppWindowNavigationPolicy, applyGuestWebPreferences } from '@jini-ai/desktop-host/electron/navigation-policy';
import { readWindowBounds, resolveWindowBounds, windowBoundsFilePath } from '@jini-ai/desktop-host/electron/usability';

installAppWindowNavigationPolicy({ contents: win.webContents, appOrigin, openExternal: ({ url }) => shell.openExternal(url) });
// Optional: sign-in pages always open in the default browser, even on the app origin.
// installAppWindowNavigationPolicy({ ..., isExternalSignInUrl: ({ url }) => new URL(url).pathname.startsWith('/sign-in') });
contents.on('will-attach-webview', (_e, webPreferences) => applyGuestWebPreferences({ webPreferences, preloadPath }));
const key = windowBoundsFilePath({ userDataDir, fileName: 'window-bounds.json', joinPath: ({ directory, filename }) => path.join(directory, filename) });
const bounds = resolveWindowBounds({ stored: readWindowBounds({ store: jsonStore, key }), displays: screen.getAllDisplays(), fallback });
```

### Wiring: manual update check and desktop preferences

- **Needs injected:** for `createUpdateCheckNow` (`./electron/updates`), the host's eligibility
  (`isPackaged`, `skipReason`), the automatic-updates read, the controller's `readyVersion` and
  `showReadyPrompt`, a lazy `loadUpdater`, `notify`/`log`, an `UpdateCheckCopy` (every notice's
  words), a redacting `describeErrorForLog` and a `describeErrorMessage` (the failed check's text for
  `copy.notice`; caught errors reach both raw); `registerUpdateCheckIpc` takes the host's channel.
  For `./electron/preferences`, a `PreferenceFilePort` (`read`/`withLock`/`writeAtomic`), the file
  path, keys, bounds, choices, channels, error codes, menu labels and an `onProblem` warning hook.
- **Provides:** one in-flight manual check (repeat clicks join it; look-only when automatic updates
  are off), `isNetworkUpdateError`; key-level preference read/write that never overwrites unreadable
  bytes, `persistedCheckbox`/`persistedRadioGroup` that restore the last saved state on a failed save,
  `refreshRadioGroup`/`refreshCheckboxesByLabel`, and `registerPreferenceIpc` (sender check first).
- **Never imports:** `electron`, `node:fs`, host copy, host paths or channel names; menu composition
  (which items sit in which menu) stays with the host.

```ts
import { createUpdateCheckNow, registerUpdateCheckIpc } from '@jini-ai/desktop-host/electron/updates';
import { persistedCheckbox, readPreferenceValue, writePreferenceValue } from '@jini-ai/desktop-host/electron/preferences';

const file = { read: readJsonFile, withLock: withFileLock, writeAtomic: writeJsonFileAtomic };
const auto = () => readPreferenceValue({ file, filePath, key: 'automaticUpdates', parse: ({ value }) => value !== false, fallback: true });
const item = persistedCheckbox({ label: copy.automaticUpdates, checked: auto(), onError,
  save: ({ checked }) => writePreferenceValue({ file, filePath, key: 'automaticUpdates', value: checked }) });
const check = createUpdateCheckNow({ ...eligibility, automaticUpdates: auto, copy: hostUpdateCopy, describeErrorForLog, describeErrorMessage, notify, log });
registerUpdateCheckIpc({ ipcMain, channel: HOST_CHECK_FOR_UPDATES_CHANNEL, checkNow: check.checkNow });
```

### Wiring: desktop updater lifecycle and native update boxes

- **Needs injected:** for `createDesktopUpdater` (`./electron/updates`), `DesktopUpdaterPorts`:
  the automatic-updates read/save, the host's `skipReason`, a lazy `loadNativeUpdater`, `quitIdle`,
  a `createController` factory (normally `./shell/auto-update-controller` bound to the host's
  controller inputs, read at start), the "Update ready" prompt and a `DesktopUpdaterReporter`
  (`skipped`/`startFailed`; the host owns the log wording). For the native boxes, a
  `NativeDialogPort` (Electron's `dialog`), a `WindowListPort` (`BrowserWindow`), an
  `UpdateReadyPromptCopy`, an `OthersOpenCopy` and the notice's acknowledge label.
- **Provides:** one start in flight (repeat starts and a manual check join it), OFF that persists
  first and then disables native downloads/installs, `finalQuitHeldForUpdate` (held exactly when the
  controller installs; never when the preference is off), `loadUpdaterForCheck` for
  `createUpdateCheckNow`, and boxes parented to the focused window (Restart is button 0).
- **Never imports:** `electron`, a console, product copy, env names or the shell controller itself.
  Architecture: [extraction-plan](../../ADS-memory/reports/jini-port/extraction-plan.md).

```ts
import { createDesktopUpdater, promptUpdateReady } from '@jini-ai/desktop-host/electron/updates';
import { createAutoUpdateController } from '@jini-ai/desktop-host/shell/auto-update-controller';

const updater = createDesktopUpdater({ ports: { automaticUpdates, saveAutomaticUpdates, skipReason, quitIdle,
  loadNativeUpdater: async () => autoUpdater,
  createController: ({ updater, promptUpdateReady }) => createAutoUpdateController({ ...controllerInputs(), updater, promptUpdateReady }),
  promptUpdateReady: ({ version }) => promptUpdateReady({ dialog, windows: BrowserWindow, automaticUpdates, version, copy: readyCopy }),
  reporter: { skipped: ({ reason }) => log(`updates off: ${reason}`), startFailed: ({ error }) => logError(error) } } });
updater.startInBackground();
app.on('before-quit', event => { if (updater.finalQuitHeldForUpdate()) event.preventDefault(); });
```

### Wiring: preload channel subscriber and `<webview>` types

- **Needs injected:** for `createPreloadSubscriber` (`./electron/preload`), a `PreloadIpcListenerPort`
  (`on`/`removeListener`, args-object shaped) that passes `handler` through to Electron unchanged.
- **Provides:** a `PreloadSubscribe` that forwards only the payload (never the raw IPC event and its
  `sender`) and returns a cleanup removing exactly that listener. `./electron/webview` provides
  DOM-free structural types (`WebviewDidFailLoadDetail`, `WebviewFoundInPageDetail`, `WebviewTagMethods`, ...).
- **Stays with the host:** the channel allowlist (only fixed contract channels are ever subscribed),
  `contextBridge` globals, and the `declare global` / JSX `webview` registration that combines these
  types with `Event`/`HTMLElement`.
- **Never imports:** `electron`, React, or DOM lib types.

```ts
import { createPreloadSubscriber } from '@jini-ai/desktop-host/electron/preload';

const subscribe = createPreloadSubscriber({ ipcRenderer: {
  on: ({ channel, handler }) => ipcRenderer.on(channel, handler),
  removeListener: ({ channel, handler }) => ipcRenderer.removeListener(channel, handler),
} });
contextBridge.exposeInMainWorld('hostBridge', { onZoomCommand: ({ listener }) => subscribe({ channel: ZOOM_COMMAND_CHANNEL, listener }) });
```

Main checks each message the preload sends with `isTrustedSender`, from the same entry. It admits
only the expected window's main frame on a URL the host allows, and returns `false` rather than
throwing for a destroyed window or disposed frame:

```ts
import { isTrustedSender } from '@jini-ai/desktop-host/electron/preload';

ipcMain.handle(channel, (event) => {
  if (!isTrustedSender({ event, window: appWindow, isAllowedUrl: ({ url }) => url === APP_URL })) throw new Error(refusal);
  return work();
});
```

Architecture: [extraction-plan.md](../../ADS-memory/reports/jini-port/extraction-plan.md).

### Wiring: boot-time toolchain setup and site-discovery lanes

- **Needs injected:** for `prepareNodeToolchainEnvBestEffort` (`./node-toolchain`), the host's bound
  `writeNodeToolchain` (returns `null` for a transient launch, may throw), its bound
  `buildNodeToolchainEnv` (which carries the host's own env-variable names) and a `report` sink for
  `NodeToolchainSetupEvent`s. For `createSiteDiscoveryLanes`, the host's `discover({ scanRoots, signal })`.
- **Provides:** the toolchain env or `undefined`, never a throw; and `SiteDiscoveryLanes` whose rescan
  and picker-validation lanes cancel only their own previous scan, with `abortAll` for before-quit.
  A discoverer that throws synchronously rejects its scan instead of throwing into the boot path.
- **Stays with the host:** boot-mode choice, user-data and toolchain paths, env-variable names, and the
  warning copy for each setup event.
- **Never imports:** `electron`, `node:fs`, or a console/logging formatter.

```ts
import { createSiteDiscoveryLanes, prepareNodeToolchainEnvBestEffort } from '@jini-ai/desktop-host/node-toolchain';

const toolchainEnv = prepareNodeToolchainEnvBestEffort({ userDataDir, electronPath: process.execPath, npmRoot,
  writeNodeToolchain, buildNodeToolchainEnv, report: (event) => warn({ message: hostWarningFor({ event }) }) });
const discovery = createSiteDiscoveryLanes({ discover: ({ scanRoots, signal }) => discoverSites({ scanRoots, signal }) });
app.on('before-quit', () => discovery.abortAll());
```

Architecture: [extraction-plan.md](../../ADS-memory/reports/jini-port/extraction-plan.md).

### Wiring: native shell bindings (Find menu and node toolchain)

These `./shell/*` entries hold no policy of their own; each binds an existing entry to Electron's
positional shapes or to Node's real `fs`/`execFile`, and every product value is injected.

- **`./shell/find-menu`** (`nativeFindMenu`, `sendNativeFindToggle`) over `./electron/usability`'s
  `findMenu`. **Needs injected:** the deployed toggle `channel` and the `{ menu, item }` labels.
- **`./shell/node-toolchain`** (`bindNodeToolchain`) over `./node-toolchain`. **Needs injected:** the
  shim banner `generatedComment` and the two env names (`toolchainEnvName`, `npmRootEnvName`) that the
  host's stdio launch resolver reads. Returns `{ writeNodeToolchain, buildNodeToolchainEnv,
  buildNodeToolchainShims }`, the shape `prepareNodeToolchainEnvBestEffort` takes. Writes under
  `<userDataDir>/node-toolchain/{bin,npm-cache,npm-prefix}`.
- **Stays with the host:** every channel name, env name, banner, label, message and path.
- **Never imports:** `electron` (structural ports only).

```ts
import { nativeFindMenu } from '@jini-ai/desktop-host/shell/find-menu';
import { bindNodeToolchain } from '@jini-ai/desktop-host/shell/node-toolchain';

const find = nativeFindMenu({ channel: FIND_TOGGLE_CHANNEL, labels: { menu: 'Find', item: 'Find in Page…' } });
const { writeNodeToolchain, buildNodeToolchainEnv } = bindNodeToolchain({ generatedComment, toolchainEnvName, npmRootEnvName });
```

### Wiring: Electron session bootstrap

- **Needs injected:** a `SessionNet` (Electron `net`), the partition's `Session` (`CookieJarSession` for
  the cookie lookup, `HeaderArmingSession` for header arming), and every host value: URLs (already
  guarded, e.g. loopback-only, before the call), the session cookie name, the partition prefix and
  key, the header name/value, the outcome `label`, and a `describeError({ error })` that turns a raw
  transport error into the outcome's `reason` text.
- **Provides:** `exchangeSessionJson` / `exchangeSessionRequest` (a request bound to the session's own
  cookie jar via `useSessionCookies`, drained, resolving `SessionOutcome` only on `end` and never
  rejecting for an HTTP or transport failure), `probeSession` (cookie-by-name cheap negative, then the
  server's answer), `hasSessionCookie`, `persistentPartitionName`, and `armExactUrlHeader`.
- **Stays with the host:** endpoint paths, cookie/partition/header names, the URL guard and its refusal
  copy, credential validation, and the probe-then-redeem policy.
- **Never imports:** `electron`, other `@jini-ai/*` implementations, or a logger.

```ts
import { exchangeSessionJson, probeSession, persistentPartitionName } from '@jini-ai/desktop-host/electron/session-bootstrap';

const partition = persistentPartitionName({ prefix: 'site-', key: path.resolve(siteDir) });
const jar = session.fromPartition(partition);
const origin = assertLoopback({ url: adminUrl });
const valid = await probeSession({ net, session: jar, url: new URL(ME_PATH, origin).href, cookieName: SESSION_COOKIE });
if (!valid) await exchangeSessionJson({ net, session: jar, url: new URL(REDEEM_PATH, origin).href, body: JSON.stringify({ token }), label: 'redeem', describeError: ({ error }) => error.message });
```

Architecture: [extraction-plan.md](../../ADS-memory/reports/jini-port/extraction-plan.md).

### Wiring: standalone app window and dock icon

- **Needs injected:** for `createAppWindow` — the `url`, window `title`, `preloadPath` and an optional
  `partition`, plus `AppWindowPorts` (`createBrowserWindow`, `installNavigationPolicy`) and an optional
  self-test `trackWindow`; for `applyDockIcon` — `app.dock` (`DockIconPort`, `undefined` off macOS),
  the icon path and a `reportFailure({ error })` reporter that receives the raw caught value.
- **Provides:** `appWindowOptions` (sandboxed, isolated, preload-bearing options; per-site partition
  only when given) and `createAppWindow` (create, track, pin the title, install the boundary on the
  URL's parsed origin, then load — that order is tested), and best-effort `applyDockIcon`.
- **Stays with the host:** the default title, icon asset, failure log copy and which navigation policy
  to install (normally `installAppWindowNavigationPolicy` from `./electron/navigation-policy`).
- **Never imports:** `electron`, other `@jini-ai/*` implementations, `console` or a logger.

```ts
import { createAppWindow, applyDockIcon } from '@jini-ai/desktop-host/electron/windows';
import { installAppWindowNavigationPolicy } from '@jini-ai/desktop-host/electron/navigation-policy';

const win = createAppWindow({ url, title: siteName ?? APP_TITLE, preloadPath: PRELOAD, ports: {
  createBrowserWindow: (options) => new BrowserWindow(options),
  installNavigationPolicy: ({ contents, appOrigin }) =>
    installAppWindowNavigationPolicy({ contents, appOrigin, openExternal: ({ url }) => void shell.openExternal(url) }),
} }, { partition, selftest, trackWindow: tracker?.add });
applyDockIcon({ dock: app.dock, iconPath: ICON, reportFailure: ({ error }) => log.warn({ message: 'dock icon not set' }, { error }) });
```

Architecture: [extraction-plan.md](../../ADS-memory/reports/jini-port/extraction-plan.md).

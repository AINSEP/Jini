## 0.7.70

- Provide opt-in macOS and Windows installer settings for electron-builder 26.18 or later with host-supplied signing.

- Expose the IPC peer on launched sidecars for request and reply channels.

- Ignore a delayed restart choice when a different release or updater has taken over while the dialog was open.

- Allow desktop hosts to keep background checks and downloads while requiring an explicit install action.

- Keep existing host implementations compatible while exposing save failures, IPC peers and calendar availability on the supplied implementations.

- Keep the preload bridge as the receiver when reading the app version or checking for updates, so methods can use host state.

- Include a masked errorMessage alongside desktop update diagnostics.

- Support native unload prompts and confirmation before close and quit drains.

## 0.7.68

- Add `installMicrophonePermissions` to `@jini-ai/desktop-host/electron`: audio only, for the app main frame only, with the host keeping its handlers for every other permission.

## 0.7.66

- The `shell/auto-update-controller` wrapper accepts `describeErrorForLog` and passes it to the controller, as the inner controller already allowed.

## 0.7.65

- Let hosts format the original background updater failure for their own redacted logs, using the same formatter shape as manual update checks.

## 0.7.62

- Export `isTrustedSender` from `@jini-ai/desktop-host/electron/preload`: a check that a message came from the expected window's main frame on an allowed URL.

## 0.7.58

- Leave the error reference out of a message when no incident was recorded, instead of quoting the all-zero placeholder.

## 0.7.49

- Let desktop hosts opt in to bounded, redacted error messages in their file logger. Console and other error descriptions retain their existing output.

## 0.7.48

- `createElectronDesktopHost` takes optional `beforeClose` and `beforeQuit` waits: a window stays open until the host has saved, and a quit waits for windows and then services. Each wait has a deadline and reports a `ShutdownWaitError` code before proceeding. Nothing changes without them.

- Hold window close requests during service shutdown and avoid duplicate window saves.

## 0.7.47

- Save window storage before quit. `createElectronDesktopHost` flushes the sessions of the windows it opened when the app's `onWillQuit` port is bound, and `@jini-ai/desktop-host/shutdown` adds `createStorageFlush` for hosts that open sessions themselves.

- Add `createSystemNotificationChannel`, a system-notification channel for desktop notifications, to `./electron`. Add window actions (zoom in, zoom out, reset zoom, reload, developer tools) with assistant tool registrations to `./electron/usability`.

- The partition holder record is no longer rewritten and flushed to disk every few seconds while the app is open. It is written when it changes, and retried a few times after a failed write. `heartbeatMs` is still accepted and now does nothing.

## 0.7.45

- Log the update install handoff, and log again when the fallback timer quits the app. The new message-table entries are optional.

## 0.7.44

- `createFileLogger` now creates the log folder and reports the first failed write, with its error code, through diagnostics or the console.

## 0.7.20

- Align the package version with the 0.7.20 release. No API changes.

## 0.7.19

- Support the updated screenshot host contract.

## 0.7.15

- Adds `isExternalSignInUrl` to the app-window policy so same-origin sign-in links open in the default browser.

# @jini-ai/desktop-host

## 0.7.6

### Changes

- Use safe error reporting across renderer, Electron IPC, capture, and update boundaries.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Add reusable window, session-bootstrap, preload, preference, updater, speech, and toolchain services with injected host policies.
- Route caught failures through host reporters and prevent fallback log serialization from throwing again.

## 0.7.2

### Patch Changes

- @jini-ai/core@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1

## 0.7.0

### Patch Changes

- Updated dependencies [8fe045b]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [39cf677]
  - @jini-ai/core@0.7.0

## 0.6.17

### Patch Changes

- Version bump only.

## 0.6.13

### Patch Changes

- Updated dependencies [7479159]
- Updated dependencies [c31264d]
- Updated dependencies [0728914]
- Updated dependencies [6ecbdb2]
- Updated dependencies [63bacc5]
  - @jini-ai/core@0.6.13

## 0.6.12

### Patch Changes

- @jini-ai/core@0.6.12

## 0.6.11

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @jini-ai/core@0.6.11

## 0.6.10

### Patch Changes

- Updated dependencies [22f0619]
- Updated dependencies [82ed2d3]
- Updated dependencies [5a3de86]
  - @jini-ai/core@0.6.10

## 0.4.3 — 2026-10-22

- 2026-10-22: Native Electron URL capture and private loopback render bridge, security fixes, coverage.

## 0.4.2

### Patch Changes

- Host clean-up release (2026-10-08): code the first host moved into Jini, plus the Jini clean-up (see the commit log since 0.4.1).

## 0.4.1 — 2026-10-04

- The macOS speech helper compiles asynchronously.
- Internal `@jini-ai/*` dependencies are caret ranges (`workspace:^`) instead of exact pins, so a host on a newer patch resolves a single copy without an override.

## 0.4.0 — 2026-10-02

### BREAKING

- Desktop clocks/logging adopt core ports; native updater/navigation ABIs replace custom wrappers. Native macOS speech source remains an explicit runtime export.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## 0.6.19

- Compile the macOS speech helper through the asynchronous `execFileAsync` port, and await it in availability/transcription. Concurrent first-use calls share compilation so Electron's main thread stays responsive while Swift builds the helper.
- **BREAKING:** `ensureHelperCompiled` now returns `Promise<CompileResult>` and requires `execFileAsync`. Its optional legacy `spawnSync` dependency is accepted for source compatibility but never invoked.
- Repair desktop-host test fixture types for filesystem options, legacy popup registration, mutable updater flags, single-instance notifications, IPC rejections and native toolchain errors without changing their assertions.
- **BREAKING:** Replace `HostLogger` with core `Logger`; import the type from `@jini-ai/core/primitives`. File logging accepts the optional `error` bag and records its normalized value.
- Accept native Electron navigation and electron-updater callback ABIs directly. Keep the existing object registrations as union members (`LegacyNavigableContents`, `LegacyUpdaterLike`) while hosts remove their glue.
- Controller clocks use core `Clock`, with the legacy `now` callback retained. Export `createElectronUpdaterAdapter`, `createNodeUpdateTimers`, `defaultUpdateMessages` and `defaultUpdateTiming`. Node timers and reference timing/copy are defaults; hosts may override them in parameter two. Reference timeout values are unchanged.

### Desktop host integration

- Publish `./electron/usability`, `./speech`, and `./speech/macos` alongside
  `./shutdown`, `./electron/navigation-policy`, `./electron/updates`, and
  `./node-toolchain`. Declare all subpath runtimes and ship the native Swift helper
  at `./speech/macos/speech-helper.swift`; the build copies it into `dist`.
- **BREAKING:** Existing functions, factories, constructors, and injected
  Electron/Tauri/filesystem/timer ports now take a required-arguments object and
  an optional-arguments object. Optional-only APIs take `{}` first; zero-input
  lifecycle methods remain parameterless. Export names are preserved and only the updater/navigation migration above retains legacy registration unions. Bridge validation narrows `args.value`;
  file loggers accept an optional object-argument append port.
- **BREAKING:** Usability and speech ports, menu callbacks, sender guards, path
  joiners, and native transcriber process/filesystem bindings use object arguments
  too. Host adapters translate native callbacks and preserve IPC channel payloads.
  Add package integration contracts and adapt the generalized characterization
  fixtures without changing their behavioral assertions.
- No version or dependency changes. Verification is not run by owner directive.

- Add `./shutdown`, `./electron/navigation-policy`, `./electron/updates`, and
  `./node-toolchain` with required input objects and injected host ports. Updates
  permit multiple running instances and install only when no sibling remains.
  Existing exports and version remain unchanged.
- Add generalized policy and adapter tests, deterministic timer/failure cases,
  and a runtime-source neutrality guard.

## 0.1.2

### Patch Changes

- Add top-level `main`/`types` fields alongside the existing `exports` map. A consumer on
  TypeScript's classic `moduleResolution: "node"` (node10) — which ignores `package.json#exports`
  entirely — could not resolve this package's types at all (`TS2307: Cannot find module`) even
  after the previous exports-map fix restored `require()` at runtime; type resolution and runtime
  resolution are separate algorithms. Verified against a real external consumer (whose
  tsconfig uses this legacy resolution mode): adding these two fields, with its tsconfig completely
  unchanged, made the error disappear. Also fixes absolute-path `require()` (distinct from a bare
  specifier, which already worked) for the same reason — `main` was previously absent.

  Purely additive: every modern resolver (Node's own runtime `exports` resolution, TypeScript's
  `bundler`/`node16`/`nodenext`) prefers `exports` over `main`/`types` when both are present, so
  this changes nothing for a consumer already on a modern resolver.

- Updated dependencies
  - @jini-ai/core@0.1.2

## 0.1.1

### Patch Changes

- Add a `"default"` export condition to every published package's `exports` map — every one of
  them lacked it, which meant `require()` failed with `ERR_PACKAGE_PATH_NOT_EXPORTED` for any
  CommonJS consumer (found via a real external integration attempt; Node needs `require(esm)`
  support, i.e. Node >=22.12, for this to resolve).

  `@jini-ai/agent-runtime`:

  - **New**: `RuntimeBuildOptions.permissionMode` (`'bypass' | 'restricted'`) lets a caller opt a
    run OUT of the auto-approve-every-permission-prompt flag every def with one
    (`bypassPermissions` / `--yolo` / `--dangerously-skip-permissions`) previously pushed
    unconditionally, with no way to turn it off. Omitting it keeps today's default (bypass)
    behavior unchanged.
  - **New**: `ClaudeStreamEvent`, `CopilotStreamEvent`, and `QoderEvent` are now real exported
    discriminated unions instead of `Record<string, unknown>` — a real external consumer guessed a
    nonexistent field name (`event.text` instead of the actual `event.delta`) against the old
    untyped sink and silently lost every streamed token with no compile or runtime error.
  - Fixed a doc/implementation mismatch in `claude-stream.ts`: the module doc claimed `tool_result`
    events carry `{ tool_use_id, content, is_error }`; the actual emitted shape is
    `{ toolUseId, content, isError }`.

  `@jini-ai/daemon`: `AgentExecutorRunInput.permissionMode` forwards the new
  `RuntimeBuildOptions.permissionMode` through to `buildArgs`, so a host can actually reach the new
  opt-out from the daemon's real run-input surface, not just from `@jini-ai/agent-runtime` in
  isolation.

  `@jini-ai/agentic`: `setAtPointer` no longer throws on a malformed (e.g. missing leading `/`)
  `updateDataModel` path — degrades to a no-op like its sibling `getAtPointer`, matching this
  package's own "a bad binding must not crash the renderer" contract. That path is agent-authored
  wire data with no error boundary above it in any host, so the uncaught throw could unmount an
  entire chat UI from ~40 bytes of malformed input.

  `@jini-ai/chat-react`: a local (client-resolved) A2UI button action is no longer a silent no-op —
  `A2uiSurfaceCard` now surfaces the resolved value. New `ExtEventErrorBoundary` confines a
  `kind: 'ext'` event group's renderer to its own card instead of letting a render/effect-phase
  throw from agent-controlled content unmount the whole chat root (there was no error boundary
  anywhere in this package or its hosts before this).

- Updated dependencies
  - @jini-ai/core@0.1.1

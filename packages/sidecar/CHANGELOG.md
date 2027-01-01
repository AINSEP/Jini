# @jini-ai/sidecar

## 0.7.70

- Correct the page discovery imports, registry writer, plugin namespace and loopback receiver options in the package examples.

- Recognize exited Linux children before their parent collects them. Shutdown polling no longer waits for those processes, and sidecar discovery stops returning their daemon records.

## 0.7.58

- Leave the error reference out of a message when no incident was recorded, instead of quoting the all-zero placeholder.

## 0.7.6

### Changes

- Handle IPC send and supervisor failures without leaking raw errors.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Add supervision, parent watchdog, and daemon park-recovery helpers.
- Require injected file writers and process-control ports and split IPC request settlement into smaller operations.

## 0.7.2

### Patch Changes

- @jini-ai/core@0.7.2
- @jini-ai/platform@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1
  - @jini-ai/platform@0.7.1

## 0.7.0

### Patch Changes

- Updated dependencies [8fe045b]
- Updated dependencies [c393010]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [39cf677]
  - @jini-ai/core@0.7.0
  - @jini-ai/platform@0.7.0

## 0.6.22

- Supervision moved to `src/supervision/`; published entry points are unchanged. The supervisor rediscovers a replacement sidecar.

## 0.6.21

- Native IPC carries a handler's explicit public `refusalReason` (1–1024 characters) back to the caller instead of a generic "IPC request refused"; raw handler errors still never cross the channel.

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

## 0.4.4 — 2026-10-22

- 2026-10-22: Daemon registry, JSON IPC and respawn-policy refactors, coverage.

## 0.4.3 — 2026-10-13

- Windows: the Node supervisor stops its daemon gracefully by closing a stdin pipe (launch env `JINI_STOP_ON_STDIN_EOF=1`), waits 5s, then falls back to `taskkill /T /F`. POSIX is unchanged. Hosts opt in by running their disposal on stdin `end` when the flag is set.

## 0.4.2 — 2026-10-13

- The Node supervisor imports `@jini-ai/platform/command` and `/process` instead of the platform root; peer `@jini-ai/platform` floor is now `^0.5.5`.

## 0.4.1

### Patch Changes

- Host clean-up release (2026-10-08): code the first host moved into Jini, plus the Jini clean-up (see the commit log since 0.4.0).

## 0.4.0 — 2026-10-02

### BREAKING

- Atomic filesystem handling is canonical in platform and Node supervisor defaults are isolated in ./supervisor/node.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## 0.6.19

- Fix supervisor test compilation by checking event-array emptiness without narrowing later lifecycle events to `never`.

- BREAKING: Node supervisor defaults and their types are available only from `./supervisor/node`, no longer the root or generic supervisor. The generic supervisor keeps its injected process ports and universal runtime entry.

- Adopt shared kernel contracts and preserve the module rationale in neutral documentation.
- Runtime JSON writes now preserve destination modes and fsync file plus parent directory, reject unserializable JSON, and clean failed owned temp writes.

- **BREAKING:** Existing public helpers and data-bearing ports now take required and optional argument objects. Registry adapters and supervisor event/kill ports follow the same convention; migrate callers using `API.md` and the archived migration inventory.
- Expose the respawn policy and supervisor from the library barrel; declare runtimes for all subpaths.

- Add respawn-policy and supervisor subpaths with injected lifecycle ports, platform process/tree adapters and shared daemon registry support.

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

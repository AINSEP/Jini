# @jini-ai/cli

## 0.7.6

### Changes

- Version aligned with the 0.7.6 release.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Add bounded stdin and quiet-line readers that stop when their input closes.
- Accept injected writer and operating-system ports and remove the unused platform dependency.

## 0.7.2

### Patch Changes

- @jini-ai/core@0.7.2
- @jini-ai/platform@0.7.2
- @jini-ai/sidecar@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1
  - @jini-ai/sidecar@0.7.1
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
  - @jini-ai/sidecar@0.7.0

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

## 0.4.2 — 2026-10-22

- 2026-10-22: Complexity refactors, coverage.

## 0.4.1

### Patch Changes

- Host clean-up release (2026-10-08): code the first host moved into Jini, plus the Jini clean-up (see the commit log since 0.4.0).

## 0.4.0 — 2026-10-02

### BREAKING

- Shared sanitization now comes from core/text and loopback policy from platform/net. Public helpers use required/optional argument objects.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## 0.6.19

- Fix command and discovery test calls to match required/optional argument objects, and create the command-registry token with core's `{ id }` argument.

- **BREAKING:** Remove CLI sanitizeUntrustedText/SanitizeTextOptions/stripControlSequences exports;
  callers import core/text. Remove redactSecretLike in favor of core redactSecrets with explicit
  aggressive policy for former direct opaque-token users. Its category markers and PII masking
  are covered by migration vectors; core's default remains conservative. Terminal transport and
  recursive JSON sanitization keep their frozen lowercase output.
- Depend on platform/net for daemon URL loopback checks; recognize full IPv4 loopback range and
  dotted localhost. Mapped IPv6 retains remote-warning behavior. Tests are written, not run.

- Emit structured JSON HTTP failures through injected ports for unknown codes, response-size and
  body-read failures. Include the truncation marker within diagnostic maxLength and correct the
  binary version rationale. Regression tests are written, not run (owner directive).

- **BREAKING:** Public helpers, command handlers/registrations and injected I/O ports now take required and optional argument objects. Output, exit, warning and file-reader ports receive `{ text }`, `{ code }`, `{ message }` and `{ path }`. See `API.md` and the archived migration inventory.
- Expose introspection from the library barrel and declare its universal runtime without importing the binary entrypoint.

- Add an introspection subpath for structural Commander trees and MCP schemas with required host exclusions and tool-name prefix.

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
  - @jini-ai/sidecar@0.1.2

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
  - @jini-ai/sidecar@0.1.1

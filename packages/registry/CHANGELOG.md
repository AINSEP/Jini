## 0.7.70

- Resolve caret and tilde ranges with semver while preserving ledger spelling.

- Filter unsupported common-word matches consistently across BM25F and SQLite FTS5.

## 0.7.49

- Suppress tool hits that match only one common term when a more specific SQLite search hit exists.

- Rank a tool’s authored search question ahead of results that match only parts of the request.

## 0.7.44

- Index host tool search vocabulary in the keywords field for both plain and structured descriptions.

## 0.7.12

- **Migration for strict TypeScript hosts.** The catalog owns transactions. Pass a database with `exec` and `prepare` to `createSqliteCatalogStoreFactory`. Remove the extra `transaction` property from inline `ToolCatalogSqliteDb` adapters.
- Find tools by declared capability names even when keyword enrichment is disabled. Partial name fragments do not count as name matches.
- Run SQLite tool catalogs on either Node's built-in driver or better-sqlite3, reopen existing catalogs, and rank keywords, usage notes, and nearby terms without changing search previews.

## 0.7.6

### Changes

- Update the daemon SQLite declaration path used by registry typechecking.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Scope capability discovery and entity schemas to the current principal.
- Add reusable tool keyword metadata and remove unused database peer coupling.

## 0.7.2

### Patch Changes

- @jini-ai/core@0.7.2
- @jini-ai/platform@0.7.2
- @jini-ai/protocol@0.7.2

## 0.7.1

### Patch Changes

- Updated dependencies [873f10c]
  - @jini-ai/core@0.7.1
  - @jini-ai/platform@0.7.1
  - @jini-ai/protocol@0.7.1

## 0.7.0

### Patch Changes

- Updated dependencies [8fe045b]
- Updated dependencies [c393010]
- Updated dependencies [41ff2ff]
- Updated dependencies [a266ba8]
- Updated dependencies [2364f89]
- Updated dependencies [27063ef]
- Updated dependencies [6ab1d81]
- Updated dependencies [699b478]
- Updated dependencies [39cf677]
  - @jini-ai/core@0.7.0
  - @jini-ai/platform@0.7.0
  - @jini-ai/db@0.7.0
  - @jini-ai/protocol@0.7.0

## 0.6.17

### Patch Changes

- Version bump only.

## 0.6.13

### Patch Changes

- Updated dependencies [7479159]
- Updated dependencies [c31264d]
- Updated dependencies [0728914]
- Updated dependencies [cbce255]
- Updated dependencies [6ecbdb2]
- Updated dependencies [63bacc5]
  - @jini-ai/core@0.6.13
  - @jini-ai/protocol@0.6.13

## 0.6.12

### Patch Changes

- @jini-ai/core@0.6.12
- @jini-ai/protocol@0.6.12

## 0.6.11

### Patch Changes

- Updated dependencies
- Updated dependencies
- Updated dependencies
  - @jini-ai/core@0.6.11
  - @jini-ai/protocol@0.6.11

## 0.6.10

### Patch Changes

- Updated dependencies [22f0619]
- Updated dependencies [82ed2d3]
- Updated dependencies [3fe4d14]
- Updated dependencies [5a3de86]
  - @jini-ai/core@0.6.10
  - @jini-ai/protocol@0.6.10

## 0.5.3 — 2026-10-22

- 2026-10-22: Model-facing tool errors keep diagnostic codes, complexity refactors, coverage.

## 0.5.2 — 2026-10-08

- Host clean-up release: code the first host moved into Jini, plus the Jini clean-up (see the commit log).

## 0.5.1 — 2026-10-05

- The `@jini-ai/db` peer range is `^0.2.0 || ^0.3.0` (registry uses only db's SQLite entry, which 0.3.0 leaves unchanged), so a host on db 0.3.0 installs without a peer conflict.
- Internal `@jini-ai/*` runtime dependencies are caret ranges (`workspace:^`) instead of exact pins.

## 0.4.0 (unpublished release candidate)

## 0.5.0 — 2026-10-02

### BREAKING

- Kernel clock types replace package-local ports and storage integration remains isolated behind public optional-driver entries.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

- SQLite tool-catalog indexing moves to tool-catalog/sqlite, with a driver-free neutral tool-catalog entry.

# @jini-ai/registry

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
  - @jini-ai/protocol@0.1.2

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
  - @jini-ai/protocol@0.1.1

## 0.6.19

- Adopt shared kernel contracts and preserve the module rationale in neutral documentation.
- Add ./tool-catalog-builder and its isolated SQLite store factory; convert public registry APIs to required/optional argument objects with injected clock, database and HTTP ports. Preserve SQL, FTS5/BM25 ranking, dry-run outcomes and canonical signing bytes. Reject invalid trust/backend modes.
- BREAKING: replace package-local clock contracts with core Clock.nowMs().
- BREAKING: GithubApiRegistryClient requires core HttpClientPort.send instead of the local fetch port; RegistryClockPort, RegistryHttpPort and CatalogClock are removed. Buffered body transport failures now propagate unchanged before JSON parsing; malformed JSON retains its existing error message.

- Added neutral catalog types/port and isolated borrowed-handle FTS5 adapter.
- Preserved all existing ranking, reseed, schema and descriptor assertions.

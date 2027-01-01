## 0.7.70

- Let hosts select how changed hints, attachment transfers and unverified restores are handled. Block deletion in unverified undo batches.

- Reuse verified revision objects across captures and byte reads while checking for disk changes.

## 0.7.58

- A file-tree turn may now change any number of files by default. Hosts can set `limits.maxChanges`.

- File-tree projects no longer cap relative paths at 200 characters or 32 segments by default. Hosts can set `limits.maxPathLength` and `limits.maxDepth`. Filesystem name and path limits still apply.

- File-tree project limits can be raised without bound: metadata reads allocate as they go instead of preallocating from `limits.maxFiles`, and each limit accepts `Number.POSITIVE_INFINITY`.

## 0.7.51

- Keep file tree revisions for undo receipts with explicit durable pins and release. List revision file names, sizes, and hashes without opening their contents.

## 0.7.48

- A file-tree project no longer fails as a whole when one file has a name it cannot write back (for example one containing `:`). That file is left on disk, kept out of revisions, and returned by the new `FileTreeProject.listSkippedFiles()`. Hosts that export a project should show the list and refuse only when their application source imports a skipped file.

- Update HTML parsing and serialization to parse5 8.1.1.

- Keep undo available for verified edits to files containing NUL bytes when binary capture is enabled.

- Opt in to binary turn capture, verify current file hashes when planning undo, and retain the exact blobs needed to restore binary changes.

## 0.7.47

- Capturing a local project reads each unchanged stored object once instead of twice.

## 0.7.45

- Read saved binary files back from a file-tree project. `readRevision({ revisionId })` returns the revision's UTF-8 files as `parts` and every other file as `{ path, sha256, size }` in `binaries`. `readBytes({ revisionId, relativePath })` returns a file's exact bytes. They throw `SNAPSHOT_EXPIRED` when the revision is no longer retained, and `readBytes` throws `INVALID_PATH` when the revision has no file at that path. `target.snapshot()` is unchanged. A host that implements `FileTreeProject` itself must add both methods.

- The Node HTML entry gets `parse5` from Vibe Coding dependencies. React remains a host choice.

# Changelog

## Unreleased

- Record per-turn text changes and verify conditional Undo through host ports. Identified edit-history turns support conflict-safe Undo/Redo.

## 0.7.6

### Changes

- Fix the parser characterization test hook to return void.

## 0.7.5

### Changes

- Stable release of the 0.7.5 line: deep-pass cleanup, host-to-Jini extraction and the fixes from the 0.7.5-next prereleases.

## 0.7.4

### Changes

- Make workbench hooks injectable and adopt named argument objects in parsing and edit-history helpers.
- Split oversized helpers and cover repeated region mentions in parser checks.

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

## 0.6.16

### Patch Changes

- Remove the GitHub Copilot CLI agent: its def, `createCopilotStreamHandler`/`CopilotStreamEvent`,
  account model discovery and the `@github/copilot-sdk` optional peer, the MCP installer's `copilot`
  slug, and its icon. A saved `copilot` agent id no longer resolves (`getAgentDef` returns `null`).
  CopilotKit/AG-UI is unrelated and unchanged.

  Drop peers no runtime entry loads: `express` from core and http-kit (type-only imports; type
  consumers keep `@types/express`), `vue` from ui-kit, `react-dom` from vibecoding.

## 0.6.13

### Patch Changes

- 506196f: BREAKING (host composition): two native effects are now injected by the host instead of loaded from a sibling
  domain (guard L1 / SI-domain clean-up). No default is provided because a default would reintroduce exactly
  that edge.

  - `@jini-ai/vibecoding` node: `openFileTreeProject` (and the node store/paths inputs) require
    `filesystem: ProjectFilesystemPort` (`createReader`, `withFileLock`, `writeFileAtomicAsync`,
    `writeJsonFileAtomicAsync`). Bind the existing `@jini-ai/platform` implementations in the host's composition root (see the `ProjectFilesystemPort` doc example).
    Hosts that only use `@jini-ai/vibecoding/html*` are unaffected.
  - `@jini-ai/integrations` saved requests: `SavedRequestDeps` requires `executeCredentialedRequest`;
    pass `makeCredentialedRequest` from `@jini-ai/integrations/credentialed-http` so auditing and redaction stay bound
    to that owner.

- Updated dependencies [7479159]
- Updated dependencies [c31264d]
- Updated dependencies [0728914]
- Updated dependencies [6ecbdb2]
- Updated dependencies [63bacc5]
  - @jini-ai/core@0.6.13

## 0.6.12

### Patch Changes

- Updated dependencies
  - @jini-ai/platform@0.6.12
  - @jini-ai/core@0.6.12

## 0.6.11

### Patch Changes

- `./node` file-tree projects with revision undo and a React-free `./session`; `./html` gains a non-throwing region scan and pure region edits; async atomic writes in platform.
- Updated dependencies
- Updated dependencies
- Updated dependencies
  - @jini-ai/core@0.6.11
  - @jini-ai/platform@0.6.11

## 0.6.19

### Added

- Add `./node` real file-tree projects with content-addressed revisions, pending-journal recovery,
  external-drift capture, optional whole-candidate validation and exact pointer-part undo/redo.
- Add React-free `./session` with injectable project history/mutation; preserve React re-exports.
- Expose both retained history stacks for object/manifest garbage collection.
- Export non-throwing `scanHtmlRegions` from `./html/node`, with source-ordered inner/outer offsets,
  tags, per-region problems, document diagnostics and top-level tagging metadata.
- Export pure lookup, inner replacement, whole-element move, ambiguity comparison, handle listing
  and heading-based tagging suggestions from `./html`; slugification is supplied by the host.

### Changed

- Delegate the strict parse5 parser to the scan while preserving target validation. Ignore handle
  examples in comments and literal-text bodies (including `noscript`), and collapse reconstructed
  formatting clones to one unsafe address. The scan path keeps safe regions usable alongside
  malformed markup.
- HTML5 recovery differs from the first host's former lexical scanner: non-void self-closing syntax remains
  open, an explicit later close permits editing, unclosed top-level elements use recovered advice
  boundaries, malformed tokens follow parse5 recovery, and unquoted/upper-case handle attributes
  are recognized.

## 0.6.10

### Patch Changes

- Updated dependencies [22f0619]
- Updated dependencies [82ed2d3]
- Updated dependencies [5a3de86]
  - @jini-ai/core@0.6.10

## 0.4.3 — 2026-10-22

- 2026-10-22: Region parser and session refactors, coverage.

## 0.4.1

### Patch Changes

- Host clean-up release (2026-10-08): code the first host moved into Jini, plus the Jini clean-up (see the commit log since 0.4.0).

## 0.4.0 — 2026-10-02

### BREAKING

- Pure kernel containment and isolated HTML/React entries remain; shared ports and public object-argument contracts replace local vocabulary.
- Distribution includes runtime output, release documentation and required assets only. Process records and per-job neutrality checks are no longer part of the package surface.

## Unreleased

- Fixed compilation against the current core contracts: tool input errors use `{ message }`,
  and registry integration tests use object arguments for registry creation and listing.
  The parse5 factory return type now exposes its always-present `checkWellFormed` method.
  Error messages and parser behavior are unchanged.

- Integration follow-up: reconciled the `./core`, `./html`, `./html/node` and `./react`
  surfaces, including HTML parser/storage ports, session/history, discoverable tool registrations,
  direct tool runner, React hook and preview components. Export metadata and optional React peers
  were already present and are retained. No version change or new dependency is required.
- BREAKING: `createVibecodingSession({ target }, { historyOptions })` separates required ports
  from optional tuning. `VibecodingSessionOptions` now contains only history tuning; the required
  target lives in the new `VibecodingSessionArgs` type. `useVibecodingSession`,
  `createVibecodingToolRegistrations` and `createVibecodingToolRunner` receive `{ session }`.
- BREAKING: session subscriptions, part reads, edit batches and snapshot rewinds take named
  objects; labels are in the optional second object. Hook actions share these method types.
  The runner uses `run({ toolId, input })`. Tool wire schemas and React component props are unchanged.
- Fixed session caching for repeated part ids and reverse-order undo. Selected previews now
  refresh after history replay. Added regression, composition, export-map and whole-source
  neutrality tests, and migrated the existing React test fixtures and README API examples.
- Integration status supersedes the earlier React ownership note below: the cleared React
  directory and its dependent calls are now migrated. Tests, typechecks, builds and pack checks
  remain **not run (owner directive)**; no runtime correctness or release readiness is claimed.

- BREAKING: `applyEdit`, `applyEdits`, `correctionsFor`, `createEditHistory`, and
  `isValidRegionHandle` accept named required arguments. `createHtmlRegionTarget`
  receives optional settings as its second object, separate from storage and parser ports.
- BREAKING: `EditTarget.readPart`, `replacePart`, and `restore`, `EditHistory.transaction`
  and `restore`, `HtmlRegionParser.findRegions` and `checkWellFormed`, and
  `HtmlDocumentStore.write` accept named object arguments. Transaction labels belong
  to the optional second object. Export names and edit/history behavior are preserved.
- Updated core/HTML behavior tests and added a package neutrality guard. Verification
  is deferred by owner directive. The pre-existing React worktree remains unchanged;
  its dependent calls require migration before package verification or release.

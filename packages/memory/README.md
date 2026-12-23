# `@jini-ai/memory`

## Integration update (2026-10-01)

This section supersedes the deferred-conversion notes and positional note-store examples below.
All note-store methods now receive a required object. The factory takes the required taxonomy and
an optional object containing `subdir`, `filesystem`, `fileLock`, `now`, and `ids`. The native filesystem port
retains Node method signatures; host-owned helper callbacks receive objects. Root exports include
the note-store port and input types. The root runtime is explicitly Node.

```ts
const store = createNoteStore(
  { validTypes: ['fact'], defaultType: 'fact' },
  { subdir: 'notes', filesystem, now, ids },
);
const entry = await store.upsertEntry({ dataDir, input: { name: 'Preference', type: 'fact', body: 'Tea' } });
await store.readEntry({ dataDir, id: entry.id });
await store.updateTreeNode({ dataDir, id: entry.id, patch: { body: 'Coffee' } });
await store.writeConfig({ dataDir, patch: { enabled: false } });
parseEntryFrontmatter({ raw });
renderEntryFrontmatter({ fields, body });
new NoteStoreConfigError({ message, code }, { cause });
```

`NoteStoreFilesystemPort` can use `node:fs` promises directly. `ids()` supplies a unique safe filename
segment for each temporary write; `now()` supplies event timestamps. Native adapters remain defaults.
The file format, IDs, index activation policy, errors, containment checks and atomic rename behavior
are retained. Verification is not run (owner directive); see INTEGRATION-REPORT.md.


A durable notes capability for a daemon: Markdown files with frontmatter, a host-editable
`INDEX.md`, a bounded log of extraction attempts, and a self-verify scorecard and log.
Hosts own prompt composition and any policy for treating index links as active notes.

## Install

```sh
npm install @jini-ai/memory
```

Depends only on `@jini-ai/core`. No peer dependencies. Everything else it uses is a Node built-in.

## What you get

**The note store** — `createNoteStore(config)` returns a `NoteStore` whose every method takes the
`dataDir` to operate in, so one store instance serves many workspaces: `listEntries`, `listActiveEntries`,
`readEntry`, `upsertEntry`, `deleteEntry`, `updateTreeNode`, `buildTree`,
`readIndex`/`writeIndex`, `readConfig`/`writeConfig`, `dir`, pure `deriveId`, and an `events` emitter
carrying `NoteChangeEvent`. Types: `NoteEntry`, `NoteEntrySummary`, `NoteTreeNode`, `NoteStoreConfig`,
`NoteStoreOptions`, `NoteChangeKind`. `NoteStoreConfigError` is thrown when on-disk config cannot be
*trusted* (corrupt JSON, permission denied, a directory escaping its data root) — deliberately
distinct from "genuinely missing", so a permission failure can never silently re-enable memory.

**Frontmatter** — `parseEntryFrontmatter` / `renderEntryFrontmatter` with
`EntryFrontmatter`.

**Extraction log** — `createExtractionLog` returning an `ExtractionLog`, with `ExtractionRecord`,
`ExtractionPhase`, `ExtractionProvider`. Bounded by construction, so a long-running daemon cannot
grow it without limit.

**Self-verify** — `enforceVerify(input)` (a pure scorecard enforcer) and `createVerifyLog`, with
`EnforceVerifyInput`, `ActiveRuleForVerify`, `VerifyResult`, `VerifyStatus`, `VerifyScorecard`,
`VerifyScorecardRow`, `VerifyScorecardRowStatus`, `VerifyRecord`, `VerifyLog`.

## Argument convention (2026-10-01)

The APIs accept a required object and a separate optional settings object. Logs are created with
`createExtractionLog({}, { now, ids, defer })` or `createVerifyLog({}, { now, ids, defer })`.

## Usage

```ts
import { createNoteStore } from '@jini-ai/memory';
const store = createNoteStore({ validTypes: ['fact'], defaultType: 'fact' });
const dataDir = '/var/lib/example/workspace-1';
const entry = await store.upsertEntry({ dataDir, input: {
  name: 'Prefers pnpm', type: 'fact', body: 'Use pnpm in this repo.',
} });
await store.readEntry({ dataDir, id: entry.id });
await store.readIndex({ dataDir });
store.events.on('change', event => console.log(event.kind, event.id));
```

## Several processes, one notes folder

Stores in one process take turns by themselves. If more than one process changes the same folder, give
every store the same lock file implementation, or two processes can overwrite each other's changes:

```ts
import { withFileLock } from '@jini-ai/platform/fs/file-lock';
const store = createNoteStore({ validTypes: ['fact'], defaultType: 'fact' }, { fileLock: { withFileLock } });
```

## What's swappable

The host supplies the type taxonomy, data directory, and optional filesystem, folder lock, clock,
ID and subdirectory ports. The on-disk format and internal ID calculation stay fixed. Upserts maintain
index links; hosts can inspect or edit the raw index with `readIndex` and `writeIndex`.

## Runtime

`jini.runtime: "node"` — Node filesystem, path, crypto and event APIs.
ESM only — ships `"type": "module"` with no CommonJS `require` build.

## Provenance

See the archived provenance ledger for per-file provenance and which behavior was generalized
versus deliberately left in the originating product. Apache-2.0, inherited from Open Design — see the
repo `NOTICE`.

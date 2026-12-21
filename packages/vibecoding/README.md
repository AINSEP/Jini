# @jini-ai/vibecoding

HTML region scanning and byte-preserving edits over host-owned documents. The host supplies
storage, version checks, authorization, slug policy, and decisions about write diagnostics.

| Entry | Runtime | Contents |
| --- | --- | --- |
| `.` or `./html` | universal | Six pure edit and lookup helpers |
| `./html/node` | node | `scanHtmlRegions`, backed by the included `parse5` parser |

```ts
import { scanHtmlRegions } from '@jini-ai/vibecoding/html/node';
import { locateRegion, replaceRegionInner } from '@jini-ai/vibecoding/html';

const scan = scanHtmlRegions({ html });
const found = locateRegion({ scan, handle: 'hero' });
if ('region' in found) {
  const next = replaceRegionInner({ html, region: found.region, fragment: '<h1>Hello</h1>' });
  // Validate and persist next through the host's write path.
}
```

The scanner retains duplicate and legacy handles, marks unsafe boundaries, and reports dropped
source handles and parse errors. Offsets index the untouched input string, including UTF-16
surrogates, BOMs and CRLFs. Comments and literal text bodies do not create phantom regions.

`locateRegion` refuses absent, ambiguous and unsafe regions. `replaceRegionInner` preserves every
byte outside the supplied inner range. `moveRegion` moves a complete element and adjoining
whitespace while refusing self or descendant destinations. `regionHandlesIn` preserves source
order and duplicates; `handlesMadeAmbiguous` identifies newly worsened duplicates.
`untaggedTopLevelSections` proposes heading-based handles using the host's injected slugifier.
Import shared scan and edit types from `@jini-ai/core/contracts/site/html-region-ports`.

## Binary file-tree changes

With `openFileTreeProject` from `@jini-ai/vibecoding/node`, pass
`{ kind: 'create', path: 'icon.png', bytes }` or use `kind: 'replace'` for an existing
file. `bytes` is a `Uint8Array`. A single `applyTurn` can mix these with the existing
string changes. The project validates and commits the whole revision together, and
undo and redo preserve the exact bytes.

Set `limits.maxTextBytes` (measured in UTF-8 bytes) and `limits.maxBinaryBytes` in
the project options. Both default to 2 MiB per change. An over-limit change rejects
the turn with a `ProjectError` whose code is `TEXT_BYTE_LIMIT` or `BINARY_BYTE_LIMIT`
and whose message includes the path, byte size, and limit. An explicit
`limits.maxFileBytes` still caps every file, including externally captured files.
Without an explicit shared cap, it defaults to the larger of 2 MiB and the two
per-kind limits. The aggregate `limits.maxTreeBytes` still applies.

### Read a saved revision

`readRevision({ revisionId })` returns `{ revisionId, parts, binaries }`. `parts` maps each UTF-8
file's path to its text. `binaries` lists every other file as `{ path, sha256, size }`, without its
bytes. `readBytes({ revisionId, relativePath })` returns the exact bytes of any file in the revision.
Take the id from `getRevision()`, `capture()`, `snapshot()` or a turn result:

```ts
const { revisionId } = await project.capture();
const { parts, binaries } = await project.readRevision({ revisionId });
for (const { path } of binaries) {
  const bytes = await project.readBytes({ revisionId, relativePath: path });
}
```

Both read the saved revision, never the working tree, and neither changes the project. A binary
file is one that is not valid UTF-8, so a file made only of valid UTF-8 bytes appears in `parts`
whatever its extension. Reading a revision does not keep it: once it is no longer retained, both
calls throw a `ProjectError` with code `SNAPSHOT_EXPIRED`. `readBytes` throws `INVALID_PATH` when
the revision has no file at that path. `target.snapshot()` still refuses a tree with binary files.

## Per-turn change receipts

Use `createTurnChangeReceipt` and `undoTurnChangeReceipt` from `@jini-ai/vibecoding/core`
for text edits owned by an AI turn. Feed committed changes in commit order with the trusted turn
id and a stable part or file id. Use `null` for absence and `''` for empty content. The receipt
keeps the first before-state and final after-state for each id. Mark path-only or uncertain
evidence `unverified`, changes that overlap another writer `interleaved`, and possibly affected
but unknown ids with `{ untrackedChanges: true }`. A whole-workspace diff alone does not prove
which writer made a change. Persist receipts and consumption state in host storage if they must
survive a restart. Receipts contain original text, so do not expose them as logs.

For Undo, inject a `TurnChangeUndoPort`. Its `read` returns explicit absence for missing content
and its `apply` must compare every expected value and apply the entire batch in the same atomic
operation, or return conflicts without writing. Enforce the workspace's normal path scope and
authorization in those adapters. Undo returns `verified` after a clean apply or `unverified`
with conflicting ids and no writes. A verified batch that would restore deleted content returns
`approval-required` with the deleted ids. Use `createTurnDeleteUndoApproval` with the same
receipt, port, and workspace gateway configuration to plan the batch and confirm it as the
authenticated user. Pass the resulting token, trusted actor and gateway configuration as
`approval` in the undo options. The gateway checks scope, authority and the exact batch, and
redeems the token before the port applies the batch atomically.

For a default `createVibecodingSession`, supply `guardedReplay` in the history options and use
`session.withTurn({ turnId, work })` at the trusted boundary of a model turn. Bind the stock edit
tools to the session supplied to `work` and await all calls there. Multiple committed batches
produce one receipt when the turn ends, including partial changes when it fails. Hosts using
`createEditHistory` directly can wrap all turn writes in one `transaction({ work }, { turnId })`.
For identified turns the same port applies forward writes conditionally. Stack Undo/Redo preserve their return types and throw
`TurnChangeConflictError` on a conflict, leaving the entry in place. Calls without a turn id keep
legacy history behavior. If a host supplies its own `applyTurn`, it owns receipt recording.

Server hosts can import `createCommandHistory` and `createHistoryToolRegistrations`
from `@jini-ai/vibecoding/core`. The tool registrations use the authenticated
principal's ID as the history scope. The history limit also caps the number of
recent retired step IDs kept for deduplication. Host stores must persist the
optional `retiredCheckpoints` field with the undo/redo stacks in both save and
replay transactions, or retired-step deduplication is lost after a restart.
Older retired IDs outside that window are no longer deduplicated.

See `development/cut-log/w2-170.md` for the history of the standalone editor, session tools and
React workbench. The receipt helpers own no on-disk format and do not migrate existing project
files or private revision state. Historical specifications and decisions under `docs/` cover earlier interfaces
and the scanner's original safety rationale.

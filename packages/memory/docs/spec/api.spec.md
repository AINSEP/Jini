Spec ID: SPEC-JINI-MEMORY-API
Version: 2.0.0
Last Edited: 2026-10-03T04:10:53Z
Hash: sha256:970f786aa324f6b1bd31d69f5e5ed8c583b9bc2a7216e6db451ab3d7741b7176
spec_mode: reverse_spec


# API contract: memory

## Entry point and calling convention

`@jini-ai/memory` (`.`) is the only package export; it is Node-only. Signatures below reflect current source. Plain helper functions take a second object defaulting to `{}`; signatures below may omit the empty object. Port methods retain their declared signatures. Do not add speculative shared base types.

## Notes and text helpers

| Public call | Return / consumer dependency |
|---|---|
| `createNoteStore({ validTypes: readonly string[], defaultType: string }, optional = {})` | `NoteStore`; optional `subdir`, native-protocol `filesystem`, `now: () => number`, `ids: () => string` |
| `parseEntryFrontmatter({ raw: string })` | `{ data: EntryFrontmatter, body: string }`; fields are `name`, `description`, `type` strings |
| `renderEntryFrontmatter({ fields: EntryFrontmatter, body: string })` | `string` |
| `new NoteStoreConfigError({ message: string, code: string }, { cause?: unknown } = {})` | `Error` with `code` and optional cause |

`NoteStoreFilesystemPort` is a native Node protocol port: `mkdir`, `realpath`, `lstat`, `readFile`, `readdir`, `open`, `rename`, `unlink` retain Node signatures. It is not an object-argument wrapper. Native `fs.promises` is the default.

The returned store exposes `events: EventEmitter` and these methods:

| Call | Return |
|---|---|
| `dir({ dataDir })` | `string` |
| `deriveId({ type, name })` | `string`; deterministic ID without a write, invalid type uses the configured default |
| `readConfig({ dataDir })`; `writeConfig({ dataDir, patch: Partial<NoteStoreOptions> })` | `Promise<{ enabled: boolean }>` |
| `readIndex({ dataDir })` | `Promise<string>` |
| `writeIndex({ dataDir, body }, { silent?: boolean })` | `Promise<void>` |
| `listEntries({ dataDir })` | `Promise<NoteEntrySummary[]>` |
| `listActiveEntries({ dataDir })` | `Promise<NoteEntrySummary[]>`; only valid note IDs linked in `INDEX.md` |
| `readEntry({ dataDir, id })` | `Promise<NoteEntry \\| null>` |
| `upsertEntry({ dataDir, input: NoteUpsertInput }, { silent?: boolean, source?: string })` | `Promise<NoteEntry>` |
| `deleteEntry({ dataDir, id })` | `Promise<void>` |
| `updateTreeNode({ dataDir, id, patch: NoteTreePatch })` | `Promise<NoteEntry>` |
| `buildTree({ dataDir })` | `Promise<NoteTreeNode[]>` |

All unannotated fields above are strings. `NoteUpsertInput` requires `name`, `type`, accepts `id`, `description`, `body`; `NoteTreePatch` accepts `name`, `description`, `type`, `body`. Summaries carry `id`, `name`, `description`, `type`, numeric `updatedAt`; entries add `body`. Tree nodes add `parentId`, `path`, `kind: 'folder' | 'entry'`, ISO-string times and `childrenCount`.

## Extraction and verification

| Public call | Return / consumer dependency |
|---|---|
| `createExtractionLog({}, { now?, ids?, defer? } = {})` | `ExtractionLog`; `now/ids` are zero-argument functions, `defer({ callback }): void` |
| `createVerifyLog({}, { now?, ids?, defer? } = {})` | `VerifyLog`; same optional ports |
| `enforceVerify(input: EnforceVerifyInput)` | `VerifyResult`; supply `assistantOutput`, `activeRules: { name, check? }[]`, `hadArtifact`, `verifyEnabled`, `extractScorecard({ output }): VerifyScorecard \| null` |

`ExtractionLog` exposes `events`, `startExtraction({ userMessage, kind }): string`, `recordSkip({ userMessage, reason, kind }): string`, `recordHeuristic({ userMessage, kind, writtenCount, writtenIds }): string`, `markProvider({ id, provider }): void`, `markProposed({ id, proposedCount }): void`, `markSuccess({ id, outcome: { writtenCount, writtenIds } }): void`, `markFailed({ id, error }): void`, `list(): ExtractionRecord[]`, `remove({ id }): number`, `clear(): number`.

`VerifyLog` exposes `events`, `record({ result: VerifyResult }, { runId?, contextId? } = {}): VerifyRecord | null`, `list(): VerifyRecord[]`, `remove({ id }): number`, `clear(): number`. `VerifyResult` carries status, optional skip reason, active/covered/total/failed counts, uncovered names, artifact flag and optional scorecard status. Rows are `{ rule: string, status: 'pass' | 'fail' }`.

## Minimal wiring

```ts
import { createNoteStore } from '@jini-ai/memory';
const notes = createNoteStore({ validTypes: ['fact'], defaultType: 'fact' });
await notes.upsertEntry({ dataDir, input: { name: 'Preference', type: 'fact', body: 'Tea' } });
```

The consumer supplies the data root and retention/consent policy. Evidence: `src/index.ts`,
the exported modules and `src/__tests__/integration-ports.test.ts`; tests were read, not executed.

## Supplementary public contracts

These names are also reachable through the current export map. Parameter declarations below preserve source defaults, destructuring and collaborator types; linked declarations define result and DTO details. They do not add runtime validation beyond the behavior and error contracts. Types erase at runtime.

| Additional exported names | Kind and source |
|---|---|
| `ActiveRuleForVerify`, `VerifyScorecardRow`, `VerifyScorecardRowStatus`, `VerifyStatus` | type; [verify.ts](../../src/verify.ts) |
| `ExtractionPhase`, `ExtractionProvider` | type; [extraction-log.ts](../../src/extraction-log.ts) |
| `NoteChangeKind`, `NoteStoreConfig`, `NoteStoreOptionalArgs` | type; [note-store.ts](../../src/note-store.ts) |

## Current manifest boundary

The current `package.json` exposes `.`. Internal source exports do not create additional supported import paths. The contracts above describe source, not generated output.

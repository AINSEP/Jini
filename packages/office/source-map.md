# Office provenance

The contract design comes from [DoItForMe’s Office extraction spec](https://github.com/AINSEP/DoItForMe/blob/main/development/jini-extract-office-suite-1220.md), including Gemini’s adopted amendments. The spec cites DIFM baseline `3a25fae8f9ef227f9a6f079739b4bf3060a94f29`. The U1a fixture is a Jini implementation of the shared ports.

| Contract or model | DIFM paths at the cited baseline |
| --- | --- |
| Revisioned storage and history | `features/views-design/src/adapters/views/embedded-store.ts`, `features/documents/src/core/deck-store.ts`, `features/documents/src/adapters/slides/store.ts` |
| Files, artifacts and chart images | `features/documents/src/core/library-ports.ts`, `features/documents/src/core/slide-ports.ts`, `features/library-media/src/adapters/office-exports.ts`, `features/library-media/src/adapters/migration.ts`, `features/library-media/src/adapters/trash.ts` |
| Document and source writeback | `packages/editor/src/document.tsx`, `features/views-design/src/adapters/views/embedded.ts`, `features/notes-office/src/adapters/office.ts` |
| Deck (`@jini-ai/office/slides`) | `packages/contracts/src/slides.ts`, `features/documents/src/core/deck-store.ts` |
| Workbook (`@jini-ai/office/spreadsheets`) | `packages/sheets/src/adapters/xlsx.ts`, `features/views-design/src/adapters/views/embedded-sheets.ts` |
| PDF | `packages/pdf/src/index.ts`, `features/documents/src/adapters/pdf/signing-store.ts` |
| Notes and stickies | `features/notes-office/src/adapters/notes-migration.ts`, `features/notes-office/src/adapters/sqlite.ts`, `features/notes-office/src/adapters/stickies.ts` |

## U1b storage extraction

The following files were read at source commit `3a25fae8f9ef227f9a6f079739b4bf3060a94f29`. These files are identical at the shallow clone tip `a99665d7cc3d8a2948a44565bf9f16ea93b008e2`.

| Source path | Commit | Changes in Office |
| --- | --- | --- |
| `features/views-design/src/adapters/views/embedded-store.ts:17–76` | `3a25fae8` | Generalized the editor row, revision-checked UPDATE and append-only log into typed entity stores and a shared Jini SQLite transaction. |
| `features/library-media/src/core/library.ts:59–86,154–158` | `3a25fae8` | Extracted the batch staging, publication and unreferenced-byte cleanup flow. Object keys are unique per stage. Publish metadata, links and replacement cleanup intent in the same transaction. |
| `features/library-media/src/adapters/trash.ts:9–29` | `3a25fae8` | Extracted the persistent cleanup queue, reference recheck and delete-after-success loop. A unique object key and SQLite write transaction replace the digest/revision pair. Soft trash retains the bytes. |
| `features/library-media/src/adapters/office-exports.ts:7–21` | `3a25fae8` | Adapted batch export staging and link publication to the existing U1a artifact preconditions and opaque refs. |
| `features/library-media/src/adapters/migration.ts:2–24` | `3a25fae8` | Adapted the separately persisted object reference, metadata and links to a generic versioned artifact row and an independent blob catalog. |

## Styling rule for later Office units

Each piece must ship its default stylesheet as a separate, optional import, such as `@jini-ai/office/spreadsheets/styles.css`. JavaScript must never inject CSS. Default styles must read only `--jini-office-*` CSS custom properties for theme values, falling back to shared Jini tokens so hosts can override the variables. Components must expose stable class names and data attributes and work without any Jini CSS so hosts can supply all styling themselves. Use inline styles only for computed geometry. U1a ships no CSS.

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

## Styling rule for later Office units

Each piece must ship its default stylesheet as a separate, optional import, such as `@jini-ai/office/spreadsheets/styles.css`. JavaScript must never inject CSS. Default styles must read only `--jini-office-*` CSS custom properties for theme values, falling back to shared Jini tokens so hosts can override the variables. Components must expose stable class names and data attributes and work without any Jini CSS so hosts can supply all styling themselves. Use inline styles only for computed geometry. U1a ships no CSS.

## U2 Office agent plugin shell

| Source file | Source commit | Generalization |
| --- | --- | --- |
| `features/notes-office/src/react/OfficePage.tsx:84,139` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Move the Office mount and injected translation and status hooks into the light-DOM plugin shell and empty host fixture. |
| `features/notes-office/src/react/office.css:1,14` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Keep the Office root and scrolling selected-tab hooks, replace product styles with optional CSS backed by Office and shared Jini tokens. |
| `features/notes-office/src/core/office-i18n.ts:20` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Retain the Spanish Office opening and navigation copy and allow a host translation override. |
| `features/notes-office/src/core/stickies-i18n.ts:2` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Retain the Spanish Stickies label in the Office navigation. |
| `packages/contracts/src/office.ts:27` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Turn the docs and sheets panel distinction into plain-name page routes selected within one host fragment. |
| `features/notes-office/src/tools/office.ts:34` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Keep the catalog list arguments and search alias precedence, route each read through a host-bound catalog in the existing plugin runtime, and remove the slice and input cap. The host projects catalog rows and opaque refs. |

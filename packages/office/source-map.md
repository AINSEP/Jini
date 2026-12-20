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

## Spreadsheets

Spreadsheet extraction baseline `3a25fae8f9ef227f9a6f079739b4bf3060a94f29`.

| Source path | Adaptation |
| --- | --- |
| `packages/sheets/src/ports.ts` | Retained worksheet, cell, file codec, and SQL result contracts. |
| `packages/sheets/src/limits.ts` | Retained frozen wire constraints and separated model bounds. |
| `packages/sheets/src/service.ts` | Retained shared file inspection and query projections. |
| `packages/sheets/src/table.ts` | Retained header inference and type coercion. |
| `packages/sheets/src/adapters/workbook.ts` | Retained grid serialization and number formats with a headless model. |
| `packages/sheets/src/adapters/calculate.ts` | Exposed the formula engine through an optional adapter. |
| `packages/sheets/src/adapters/univer.ts` | Exposed the grid and reveal hooks through an optional adapter. |
| `packages/sheets/src/adapters/csv.ts` | Reused the shared dialect detector and retained CSV formula handling. |
| `packages/sheets/src/adapters/xlsx.ts` | Reused the shared reader and new-workbook writer. Kept the existing template update behavior. |
| `packages/sheets/src/adapters/node.ts` | Adapted codec composition and removed eager formula and SQL loading. |
| `features/views-design/src/adapters/views/embedded-sheets.ts` | Extracted A1 range operations, grid patching, chart metadata, and workbook export dispatch. |
| `packages/contracts/src/editor-address.ts` | Preserved worksheet, address, and range schemas for tools. |
| `packages/contracts/src/embedded-editors.ts` | Preserved patch IDs and schema shapes at the wire boundary. |
| `features/views-design/src/tools/views/embedded-tools.ts` | Retained active selection, range replies, and saved-edit tool IDs behind host ports. |
| `features/notes-office/src/tools/office.ts` | Retained spreadsheet catalog tool shapes behind the host catalog port. |
| `features/documents/src/tools/sheets/tools.ts` | Retained shared spreadsheet inspection, query, and CSV artifact registrations. |
| `features/documents/src/tools/sheets/local.ts` | Retained local picker and detached-copy IDs and input shapes. |
| `features/documents/src/core/sheets-service.ts` | Extracted Library file loading, detached copies and checked publication through Office artifacts. |
| `features/views-design/src/react/views/EmbeddedSheet.tsx` | Ported debounced grid capture, measurable mount, native selection, preview and numeric chart projection into fragment lifecycle hooks. |
| `features/views-design/src/react/views/embedded-editors.css` | Ported full-page sizing, menu, preview, suggestion and chart hooks to optional Office CSS. |
| `features/documents/src/react/sheets/sheets.css` | Ported the embedded grid layout and tokenized dimensions. |
| `apps/desktop/src/renderer/styles/difm-theme.css` | Mapped engine palette aliases to host Office variables at the grid and portal scopes. |
| `features/documents/src/react/sheets/sheets-i18n.ts` | Extracted user-visible Spanish spreadsheet and export labels for host-overridable copy. |
| `features/views-design/src/core/views-i18n.ts` | Extracted Spanish chart, suggestion, and native save labels. |

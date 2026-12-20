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

## PDF codec and fixtures

Source revision for the paths below is `a99665d7cc3d8a2948a44565bf9f16ea93b008e2`.

| Source | Change |
| --- | --- |
| `packages/pdf/assets/signature-fonts/Allura-Regular.ttf` | Preserved font or license. |
| `packages/pdf/assets/signature-fonts/GreatVibes-Regular.ttf` | Preserved font or license. |
| `packages/pdf/assets/signature-fonts/Sacramento-Regular.ttf` | Preserved font or license. |
| `packages/pdf/assets/signature-fonts/allura-OFL.txt` | Preserved font or license. |
| `packages/pdf/assets/signature-fonts/greatvibes-OFL.txt` | Preserved font or license. |
| `packages/pdf/assets/signature-fonts/sacramento-OFL.txt` | Preserved font or license. |
| `packages/pdf/fixtures/embedded.pdf` | Preserved corpus bytes or relocated fixture imports. |
| `packages/pdf/fixtures/encrypted.pdf` | Preserved corpus bytes or relocated fixture imports. |
| `packages/pdf/fixtures/flattened.pdf` | Preserved corpus bytes or relocated fixture imports. |
| `packages/pdf/fixtures/huge.pdf` | Preserved corpus bytes or relocated fixture imports. |
| `packages/pdf/fixtures/image.mjs` | Preserved corpus bytes or relocated fixture imports. |
| `packages/pdf/fixtures/malformed.pdf` | Preserved corpus bytes or relocated fixture imports. |
| `packages/pdf/fixtures/multi-page.pdf` | Preserved corpus bytes or relocated fixture imports. |
| `packages/pdf/fixtures/pdf.test.mjs` | Preserved corpus bytes or relocated fixture imports. |
| `packages/pdf/fixtures/rotated.pdf` | Preserved corpus bytes or relocated fixture imports. |
| `packages/pdf/fixtures/scanned.pdf` | Preserved corpus bytes or relocated fixture imports. |
| `packages/pdf/fixtures/signed.pdf` | Preserved corpus bytes or relocated fixture imports. |
| `packages/pdf/fixtures/simple.pdf` | Preserved corpus bytes or relocated fixture imports. |
| `packages/pdf/fixtures/unicode.pdf` | Preserved corpus bytes or relocated fixture imports. |
| `packages/pdf/fixtures/xfa.pdf` | Preserved corpus bytes or relocated fixture imports. |
| `packages/pdf/src/adapters/browser.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/adapters/node-document.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/adapters/node.ts` | Reused the file-processor merge and configured licensed font assets. |
| `packages/pdf/src/adapters/page-layout.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/adapters/pages.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/adapters/pdf-lib-fields.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/adapters/pdf-lib-load.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/adapters/pdf-lib-signing.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/adapters/pdf-lib-widgets.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/adapters/pdf-lib.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/adapters/pdfjs-text.ts` | Reused the file-processor text projection and retained PDF.js layout. |
| `packages/pdf/src/adapters/raster.ts` | Reused the file-processor raster implementation. |
| `packages/pdf/src/adapters/signing-geometry.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/adapters/signing-text.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/adapters/text-pdf.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/adapters/worker.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/form-labels.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/form-types.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/index.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/signing-placement.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/signing.ts` | Moved to the Office PDF subpath. |

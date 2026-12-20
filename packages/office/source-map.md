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

## U3 document core

The extracted paths below were verified against upstream commit
3a25fae8f9ef227f9a6f079739b4bf3060a94f29.

| Upstream path | Jini location and changes |
| --- | --- |
| features/views-design/src/adapters/views/embedded-documents.ts | src/docs/transforms.ts and src/docs/patches.ts retain the Markdown codecs, content sanitization, heading sections, inline range replacement and formatting. A portable HTML tree replaces the Node-only DOM emulator. Errors carry Office codes and the core projects full text and sections. Rich document import and host image loading belong to format adapters. |
| packages/contracts/src/embedded-editors.ts | src/docs/types.ts preserves the content discriminant and six document content patch shapes. The host retains the independent wire schemas and file import operation. |
| packages/contracts/src/live-document.ts | src/docs/types.ts preserves the selection coordinates and exact text, independent of an editor engine or IPC. |
| features/views-design/src/adapters/views/embedded.ts and features/views-design/src/adapters/views/embedded-store.ts | tests/docs-revisions.test.ts exercises revision-scoped selection, draft and accepted content, pending counts and history alongside the shared in-memory store. |
| development/tool-coverage/behavior-c.test.mjs | tests/docs-revisions.test.ts and tests/docs.test.ts adapt the section, selection, formatting, undo, Markdown and literal replacement fixtures to the headless package. |
| packages/editor/src/editor.css | styles/docs.css ports the engine-neutral surface, page attributes and content defaults to stable Office classes and token fallbacks. |

## U2 Office agent plugin shell

| Source file | Source commit | Generalization |
| --- | --- | --- |
| `features/notes-office/src/react/OfficePage.tsx:84,139` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Move the Office mount and injected translation and status hooks into the light-DOM plugin shell and empty host fixture. |
| `features/notes-office/src/react/office.css:1,14` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Keep the Office root and scrolling selected-tab hooks, replace product styles with optional CSS backed by Office and shared Jini tokens. |
| `features/notes-office/src/core/office-i18n.ts:20` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Retain the Spanish Office opening and navigation copy and allow a host translation override. |
| `features/notes-office/src/core/stickies-i18n.ts:2` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Retain the Spanish Stickies label in the Office navigation. |
| `packages/contracts/src/office.ts:27` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Turn the docs and sheets panel distinction into plain-name page routes selected within one host fragment. |
| `features/notes-office/src/tools/office.ts:34` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Keep the catalog list arguments and search alias precedence, route each read through a host-bound catalog in the existing plugin runtime, and remove the slice and input cap. The host projects catalog rows and opaque refs. |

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
| `packages/pdf/src/adapters/raster.ts` | Retained the raster fallback behind the Node adapter and exposed the raster opener port for the host file processor. |
| `packages/pdf/src/adapters/signing-geometry.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/adapters/signing-text.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/adapters/text-pdf.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/adapters/worker.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/form-labels.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/form-types.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/index.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/signing-placement.ts` | Moved to the Office PDF subpath. |
| `packages/pdf/src/signing.ts` | Moved to the Office PDF subpath. |

## PDF signing and tools

Source revision for the paths below is `a99665d7cc3d8a2948a44565bf9f16ea93b008e2`.

| Source | Change |
| --- | --- |
| `packages/contracts/src/documents-pdf.ts` | Relocated to `src/pdf/workspace.ts` and bound to Office host ports. |
| `features/documents/src/core/pdf-library.ts` | Relocated to `src/pdf/core/pdf-library.ts` and bound to Office host ports. |
| `features/documents/src/core/pdf-catalog.ts` | Relocated to `src/pdf/core/pdf-catalog.ts` and bound to Office host ports. |
| `packages/contracts/src/ocr.ts` | Retained the OCR line, word, and coordinate shapes used by PDF search. |
| `features/documents/src/core/pdf-page-reader.ts` | Relocated to `src/pdf/core/pdf-page-reader.ts` and bound to Office host ports. |
| `features/documents/src/core/pdf-signing-service.ts` | Relocated to `src/pdf/core/pdf-signing-service.ts` and bound to Office host ports. |
| `features/documents/src/core/library-ports.ts` | Relocated to `src/pdf/core/library-ports.ts` and bound to Office host ports. |
| `features/documents/src/adapters/pdf/signing.ts` | Relocated to `src/pdf/signing/signing.ts` and bound to Office host ports. |
| `features/documents/src/adapters/pdf/signing-blanks.ts` | Relocated to `src/pdf/signing/signing-blanks.ts` and bound to Office host ports. |
| `features/documents/src/adapters/pdf/signing-fields.ts` | Relocated to `src/pdf/signing/signing-fields.ts` and bound to Office host ports. |
| `features/documents/src/adapters/pdf/signing-store.ts` | Relocated to `src/pdf/signing/signing-store.ts` and bound to Office host ports. |
| `packages/commands/src/index.ts` | Preserved approval decline and cancellation status and message with explicit error codes. |
| `packages/commands/src/failures.ts` | Relocated to `src/pdf/command-errors.ts` and bound to Office host ports. |
| `features/documents/src/tools/pdf/schemas.ts` | Relocated to `src/pdf/tools/schemas.ts` and bound to Office host ports. |
| `features/documents/src/tools/pdf/signing-schemas.ts` | Relocated to `src/pdf/tools/signing-schemas.ts` and bound to Office host ports. |
| `features/documents/src/tools/pdf/form-review.ts` | Relocated to `src/pdf/tools/form-review.ts` and bound to Office host ports. |
| `features/documents/src/tools/pdf/signing-placements.ts` | Relocated to `src/pdf/tools/signing-placements.ts` and bound to Office host ports. |
| `features/documents/src/tools/pdf/signing-batch-commands.ts` | Relocated to `src/pdf/tools/signing-batch-commands.ts` and bound to Office host ports. |
| `features/documents/src/tools/pdf/signing-commands.ts` | Relocated to `src/pdf/tools/signing-commands.ts` and bound to Office host ports. |
| `features/documents/src/tools/pdf/command-ports.ts` | Relocated to `src/pdf/tools/command-ports.ts` and bound to Office host ports. |
| `packages/commands/src/output.ts` | Relocated to `src/pdf/tools/output.ts` and bound to Office host ports. |
| `packages/commands/src/revision-reader.ts` | Relocated to `src/pdf/tools/revision-reader.ts` and bound to Office host ports. |
| `features/documents/src/tools/pdf/tools.ts` | Extracted tool execution and result shaping. |
| `features/documents/src/tools/pdf/drafts.ts` | Extracted tool execution and result shaping. |
| `features/documents/src/tools/pdf/view-commands.ts` | Relocated to `src/pdf/tools/view-commands.ts` with host session and capability ports. |
| `features/documents/src/tools/pdf/page-commands.ts` | Relocated to `src/pdf/tools/page-commands.ts` with host session and capability ports. |
| `features/documents/src/tools/pdf/viewer-tools.ts` | Relocated to `src/pdf/tools/viewer-tools.ts` with host session and capability ports. |
| `features/documents/src/tools/pdf/arrange-commands.ts` | Relocated to `src/pdf/tools/arrange-commands.ts` with host session and capability ports. |
| `features/documents/src/tools/pdf/signing-questions.ts` | Relocated to `src/pdf/tools/signing-questions.ts` with host session and capability ports. |
| `features/documents/src/adapters/pdf/page-reader.ts` | Relocated to `src/pdf/signing/page-reader.ts` with host session and capability ports. |

## PDF viewer and catalog page

Source revision for the paths below is `a99665d7cc3d8a2948a44565bf9f16ea93b008e2`.

| Source | Change |
| --- | --- |
| `features/documents/src/react/pdf/PdfFields.tsx` | Relocated to `office/pdf/src/pdf/PdfFields.tsx` with host-neutral hooks. |
| `features/documents/src/react/pdf/PdfFile.tsx` | Relocated to `office/pdf/src/pdf/PdfFile.tsx` with host-neutral hooks. |
| `features/documents/src/react/pdf/PdfSigningPage.tsx` | Relocated to `office/pdf/src/pdf/PdfSigningPage.tsx` with host-neutral hooks. |
| `features/documents/src/react/pdf/PdfSigningWorkspace.tsx` | Relocated to `office/pdf/src/pdf/PdfSigningWorkspace.tsx` with host-neutral hooks. |
| `features/documents/src/react/pdf/PdfViewer.tsx` | Relocated to `office/pdf/src/pdf/PdfViewer.tsx` with host-neutral hooks. |
| `features/documents/src/react/pdf/SignatureDialog.tsx` | Relocated to `office/pdf/src/pdf/SignatureDialog.tsx` with host-neutral hooks. |
| `features/documents/src/react/pdf/SigningControls.tsx` | Relocated to `office/pdf/src/pdf/SigningControls.tsx` with host-neutral hooks. |
| `features/documents/src/react/pdf/SigningFieldDialogs.tsx` | Relocated to `office/pdf/src/pdf/SigningFieldDialogs.tsx` with host-neutral hooks. |
| `features/documents/src/react/pdf/field-geometry.ts` | Relocated to `office/pdf/src/pdf/field-geometry.ts` with host-neutral hooks. |
| `features/documents/src/react/pdf/page-order.ts` | Relocated to `office/pdf/src/pdf/page-order.ts` with host-neutral hooks. |
| `features/documents/src/react/pdf/pdf-i18n.ts` | Relocated to `office/pdf/src/pdf/pdf-i18n.ts` with host-neutral hooks. |
| `features/documents/src/react/pdf/pdf.css` | Combined into the opt-in Office PDF stylesheet with Office theme variables. |
| `features/documents/src/react/pdf/scroll-pages.ts` | Relocated to `office/pdf/src/pdf/scroll-pages.ts` with host-neutral hooks. |
| `features/documents/src/react/pdf/signing-dialog.tsx` | Relocated to `office/pdf/src/pdf/signing-dialog.tsx` with host-neutral hooks. |
| `features/documents/src/react/pdf/signing-images.tsx` | Relocated to `office/pdf/src/pdf/signing-images.tsx` with host-neutral hooks. |
| `features/documents/src/react/pdf/signing-state.ts` | Relocated to `office/pdf/src/pdf/signing-state.ts` with host-neutral hooks. |
| `features/documents/src/react/pdf/view-state.ts` | Relocated to `office/pdf/src/pdf/view-state.ts` with host-neutral hooks. |
| `features/documents/src/react/pdfs/PdfsPage.tsx` | Relocated to `office/pdf/src/pdfs/PdfsPage.tsx` with host-neutral hooks. |
| `features/documents/src/react/pdfs/pdfs-i18n.ts` | Relocated to `office/pdf/src/pdfs/pdfs-i18n.ts` with host-neutral hooks. |
| `features/documents/src/react/pdfs/pdfs.css` | Combined into the opt-in Office PDF stylesheet with Office theme variables. |
| `features/documents/src/react/ports.ts` | Relocated to `office/pdf/src/ports.ts` with host-neutral hooks. |
| `packages/contracts/src/nav/pdfs.ts` | Relocated to `Office PDF route helpers` with host-neutral hooks. |
| `apps/desktop/src/main/composition/transport/pdf.ts` | Mapped the same command IDs and projections onto the host page transport. |
| `features/documents/src/testing/PdfSigningPage.test.tsx` | Preserved viewer and signing interaction assertions in the plugin test runner. |
| `features/documents/src/testing/PdfViewer.test.tsx` | Preserved viewer and signing interaction assertions in the plugin test runner. |

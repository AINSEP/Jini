# Office provenance

The contract design comes from the originating consumer’s Office extraction spec (`development/jini-extract-office-suite-1220.md` in its repository), including Gemini’s adopted amendments. The spec cites that consumer’s baseline `3a25fae8f9ef227f9a6f079739b4bf3060a94f29`. The U1a fixture is a Jini implementation of the shared ports.

| Contract or model | Consumer paths at the cited baseline |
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

New here, with no upstream source: `src/pdf/signing/signing-async.ts`, `async-port.ts`, `async-access.ts`, `async-finish.ts` and `operation-id.ts` run signing over a host's asynchronous, workspace-scoped store. `signing-shared.ts` holds the steps both services use.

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
## Slides

Source revision `3a25fae8f9ef227f9a6f079739b4bf3060a94f29`.

- `packages/contracts/src/document-style.ts` → `src/slides/document-style.ts`. Adapted imports to Office; rendering and persistence are separate optional adapters.
- `packages/contracts/src/record-slug.ts` → `src/slides/record-slug.ts`. Adapted imports to Office; rendering and persistence are separate optional adapters.
- `packages/contracts/src/slide-html.ts` → `src/slides/slide-html.ts`. Adapted imports to Office; rendering and persistence are separate optional adapters.
- `packages/contracts/src/slides.ts` → `src/slides/schema.ts`. Adapted imports to Office; rendering and persistence are separate optional adapters.
- `features/documents/src/core/deck-store.ts` → `src/slides/store.ts`. Adapted imports to Office; rendering and persistence are separate optional adapters.
- `features/documents/src/core/slide-ports.ts` → `src/slides/slide-ports.ts`. Adapted imports to Office; rendering and persistence are separate optional adapters.
- `features/documents/src/core/slide-markups.ts` → `src/slides/slide-markups.ts`. Adapted imports to Office; rendering and persistence are separate optional adapters.
- `features/documents/src/adapters/slides/html.ts` → `src/slides/html.ts`. Adapted imports to Office; rendering and persistence are separate optional adapters.
- `features/documents/src/adapters/slides/static-html.ts` → `src/slides/static-html.ts`. Adapted imports to Office; rendering and persistence are separate optional adapters.
- `features/documents/src/adapters/slides/tailwind.ts` → `src/slides/tailwind.ts`. Adapted imports to Office; rendering and persistence are separate optional adapters.
- `features/documents/src/adapters/slides/markups.ts` → `src/slides/markups.ts`. Adapted imports to Office; rendering and persistence are separate optional adapters.
- `features/documents/src/adapters/slides/store.ts` → `src/slides/sqlite.ts`. Adapted imports to Office; rendering and persistence are separate optional adapters.
- `features/documents/src/adapters/slides/render.ts` → `src/slides/pptx.ts`. Adapted imports to Office; rendering and persistence are separate optional adapters.
- `apps/desktop/src/main/slides/screenshot-port.ts` → `src/slides/screenshot-port.ts`. Adapted imports to Office; rendering and persistence are separate optional adapters.
- `apps/desktop/src/main/slides/electron-capture.ts` → `src/slides/capture-electron.ts`. Adapted imports to Office; rendering and persistence are separate optional adapters.
- `apps/desktop/src/main/slides/render.ts` → `src/slides/adapters/browser.ts`. Adapted imports to Office; rendering and persistence are separate optional adapters.
- `packages/contracts/src/slides.ts` → `src/slides/compatibility.ts`. Keep legacy wire IDs at the host boundary.
- `packages/contracts/src/office.ts` and `features/documents/src/tools/command.ts` → `src/slides/tool-contract.ts`. Keep the Library response schema and inject the host registry.
- `features/documents/src/tools/slides/tools.ts` → `src/slides/tools.ts`. Preserve tool names and schemas with host navigation, chat surfaces and export.
- `features/documents/src/tools/slides/review.ts` → `src/slides/review.ts`. Preserve capture and markup responses with injected render and persistence.
- `features/documents/src/tools/slides/guidance.ts` → `src/slides/guidance.ts`. Point to the existing design skill.
- `features/documents/src/react/slides/AssetPicker.tsx` → `src/slides/react/AssetPicker.tsx`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `features/documents/src/react/slides/DeckEditor.tsx` → `src/slides/react/DeckEditor.tsx`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `features/documents/src/react/slides/DeckEmbed.tsx` → `src/slides/react/DeckEmbed.tsx`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `features/documents/src/react/slides/DeckTitleDialog.tsx` → `src/slides/react/DeckTitleDialog.tsx`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `features/documents/src/react/slides/HtmlDeckTools.tsx` → `src/slides/react/HtmlDeckTools.tsx`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `features/documents/src/react/slides/HtmlSlide.tsx` → `src/slides/react/HtmlSlide.tsx`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `features/documents/src/react/slides/Presenter.tsx` → `src/slides/react/Presenter.tsx`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `features/documents/src/react/slides/SlideInspector.tsx` → `src/slides/react/SlideInspector.tsx`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `features/documents/src/react/slides/SlideModal.tsx` → `src/slides/react/SlideModal.tsx`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `features/documents/src/react/slides/SlidePreview.tsx` → `src/slides/react/SlidePreview.tsx`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `features/documents/src/react/slides/SlidesPage.tsx` → `src/slides/react/SlidesPage.tsx`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `features/documents/src/react/slides/chat-deck.ts` → `src/slides/react/chat-deck.ts`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `features/documents/src/react/slides/export.ts` → `src/slides/react/export.ts`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `features/documents/src/react/slides/fullscreen.ts` → `src/slides/react/fullscreen.ts`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `features/documents/src/react/slides/live-decks.ts` → `src/slides/react/live-decks.ts`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `features/documents/src/react/slides/slide-assets.ts` → `src/slides/react/slide-assets.ts`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `features/documents/src/react/slides/slide-design.ts` → `src/slides/react/slide-design.ts`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `features/documents/src/react/slides/slide-dialogs.css` → `src/slides/styles.css`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `features/documents/src/react/slides/slides-i18n.ts` → `src/slides/react/slides-i18n.ts`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `features/documents/src/react/slides/slides.css` → `src/slides/styles.css`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `features/documents/src/react/slides/style-fields.tsx` → `src/slides/react/style-fields.tsx`. Keep Slides behavior and generalize renderer hooks, theme styling, or host bindings.
- `packages/contracts/src/nav/slides.ts` → `src/slides/routes.ts`. Preserve Slides hash routes and presentation selectors.
- `features/documents/src/core/slide-chart.ts` → `src/slides/chart.ts`. Extract spreadsheet range projection against a structural worksheet port.
- `features/documents/src/react/slides/export.ts` → `src/slides/react/delivery.ts`. Keep download delivery on the host, with the editable structured codec injected separately.

## Docs format adapters

| Upstream path | Commit | Adaptation |
| --- | --- | --- |
| `features/views-design/src/adapters/views/embedded-exports.ts` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Keep HTML and Markdown projections, move DOCX and PDF rendering to optional file processor adapters. |
| `features/views-design/src/adapters/views/embedded-documents.ts` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Resolve stored image placeholders to embedded assets via an injected reader. |
| `features/notes-office/src/adapters/word.ts` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Bind rich DOCX and legacy Word reads through the processor, with no desktop process dependency. |
| `features/notes-office/src/tools/document.ts` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Project document inputs into the plugin tool manifest and hand each wire command to a workspace binding. |
| `features/notes-office/src/tools/office.ts` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Reuse catalog command names and selectors. |
| `packages/contracts/src/embedded-editors.ts` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Share legacy patch fields with document tool input schemas. |
| `packages/contracts/src/editor-address.ts` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Preserve the wire selectors. |
| `features/views-design/src/tools/views/live-document.ts` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Move the revision-checked request/update flow to the headless docs entry. |

## Docs editor

| Upstream path | Commit | Adaptation |
| --- | --- | --- |
| `packages/editor/src/document.tsx` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Optional TipTap adapter, scoped styles and upstream license. |
| `packages/editor/src/images.tsx` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Optional TipTap adapter, scoped styles and upstream license. |
| `packages/editor/src/toolbar.tsx` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Optional TipTap adapter, scoped styles and upstream license. |
| `packages/editor/src/simple-controls.tsx` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Optional TipTap adapter, scoped styles and upstream license. |
| `packages/editor/src/tool-primitives.tsx` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Optional TipTap adapter, scoped styles and upstream license. |
| `packages/editor/src/word-tools.tsx` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Optional TipTap adapter, scoped styles and upstream license. |
| `packages/editor/src/word-extensions.ts` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Optional TipTap adapter, scoped styles and upstream license. |
| `packages/editor/src/presentation-types.ts` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Optional TipTap adapter, scoped styles and upstream license. |
| `packages/editor/src/tiptap-ui/icons.tsx` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Optional TipTap adapter, scoped styles and upstream license. |
| `packages/editor/src/tiptap-ui/toolbar.tsx` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Optional TipTap adapter, scoped styles and upstream license. |
| `packages/editor/src/editor.css` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Optional TipTap adapter, scoped styles and upstream license. |
| `packages/editor/src/editor-defaults.css` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Optional TipTap adapter, scoped styles and upstream license. |
| `packages/editor/TIPTAP-UI-LICENSE` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Optional TipTap adapter, scoped styles and upstream license. |
| `features/views-design/src/react/views/EmbeddedEditor.tsx` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Adapt live editor registration, conflicts, file actions and owner review to the Office page mount. |
| `packages/contracts/src/live-document.ts` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Keep request and snapshot fields behind the typed host port. |
| `apps/desktop/src/main/notes/adapters/fixtures/legacy-word/bilingual.doc` and `LICENSE` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Retain the binary Word compatibility fixture and its license. |
| `features/views-design/src/react/views/embedded-editors.css` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Preserve embedded file-action placement and suggestion state hooks in the page chrome. |
| `packages/contracts/src/library.ts` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Reuse the Library reference pattern at the wire boundary. |
| `features/views-design/src/tools/views/embedded-tools.ts` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Project document reads and edits, make suggestion mode optional, and pass source revision preconditions to export publication. |

Document agent commands apply saved edits directly unless the host opts into
`DocCommandHost.suggestAgentEdits`. Save and export work with the current text
and report pending suggestions without accepting them.

## Spreadsheets

Spreadsheet extraction baseline `3a25fae8f9ef227f9a6f079739b4bf3060a94f29`.

| Source path | Adaptation |
| --- | --- |
| `packages/sheets/src/ports.ts` | Retained worksheet, cell, file codec, and SQL result contracts. |
| `packages/sheets/src/limits.ts` | Separated worksheet model bounds from optional host SQL length and result limits. |
| `src/spreadsheets/sql.ts` and `src/spreadsheets/sqlite.ts` | Engine-neutral query port and default optional Node adapter with isolated in-memory SQLite and caller cancellation. |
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
| `apps/desktop/src/renderer/styles/<consumer>-theme.css` | Mapped engine palette aliases to host Office variables at the grid and portal scopes. |
| `features/documents/src/react/sheets/sheets-i18n.ts` | Extracted user-visible Spanish spreadsheet and export labels for host-overridable copy. |
| `features/views-design/src/core/views-i18n.ts` | Extracted Spanish chart, suggestion, and native save labels. |

Spreadsheet limits are host settings on the workbook and file services.
Workbook dimensions default to 1,048,576 rows and 16,384 columns, and cell
count, query and save result rows, and SQL length have no default cap.
## Notes and stickies

Source revision `3a25fae8f9ef227f9a6f079739b4bf3060a94f29`.

- `packages/contracts/src/notes.ts` — Extracted frozen note wire validators.
- `packages/contracts/src/stickies.ts` — Extracted frozen sticky wire validators and window port shape.
- `features/notes-office/src/core/notes.ts` — Extracted note normalization, revisioned edits and FTS terms.
- `features/notes-office/src/core/storage.ts` — Extracted the existing-row adapter contract.
- `features/notes-office/src/core/stickies.ts` — Extracted board order, revisioned text updates, pin state and task conversion.
- `features/notes-office/src/adapters/sqlite.ts` — Retained legacy note and links SQL with typed errors.
- `features/notes-office/src/adapters/stickies.ts` — Retained the legacy sticky JSON projection and ordering.
- `features/notes-office/src/tools/catalog.ts` — Ported command metadata and schemas, with workspace-bound transport and approval.
- `features/notes-office/src/tools/edits.ts` — Ported command metadata and schemas, with workspace-bound transport and approval.
- `features/notes-office/src/tools/search.ts` — Ported command metadata and schemas, with workspace-bound transport and approval.
- `features/notes-office/src/tools/stickies.ts` — Ported command metadata and schemas, with workspace-bound transport and approval.
- `features/notes-office/src/react/NotesPage.tsx` — Preserved UI behavior and styling hooks with host-injected ports and optional CSS.
- `features/notes-office/src/react/NoteEditor.tsx` — Preserved UI behavior and styling hooks with host-injected ports and optional CSS.
- `features/notes-office/src/react/NoteLinks.tsx` — Preserved UI behavior and styling hooks with host-injected ports and optional CSS.
- `features/notes-office/src/react/Backlinks.tsx` — Preserved UI behavior and styling hooks with host-injected ports and optional CSS.
- `features/notes-office/src/react/QuickNoteDetails.tsx` — Preserved UI behavior and styling hooks with host-injected ports and optional CSS.
- `features/notes-office/src/react/ports.ts` — Preserved UI behavior and styling hooks with host-injected ports and optional CSS.
- `features/notes-office/src/react/notes.css` — Preserved UI behavior and styling hooks with host-injected ports and optional CSS.
- `features/notes-office/src/react/stickies/StickiesBoard.tsx` — Preserved UI behavior and styling hooks with host-injected ports and optional CSS.
- `features/notes-office/src/react/stickies/StickyEditor.tsx` — Preserved UI behavior and styling hooks with host-injected ports and optional CSS.
- `features/notes-office/src/react/stickies/StickyWindow.tsx` — Preserved UI behavior and styling hooks with host-injected ports and optional CSS.
- `features/notes-office/src/react/stickies/ports.ts` — Preserved UI behavior and styling hooks with host-injected ports and optional CSS.
- `features/notes-office/src/react/stickies/stickies.css` — Preserved UI behavior and styling hooks with host-injected ports and optional CSS.

## Saved export

Source revision `3a25fae8f9ef227f9a6f079739b4bf3060a94f29`.

- `features/notes-office/src/tools/office-export.ts` — Extracted the user-byte and chat-publication workflow with explicit artifact preconditions and saved revision dispatch.
- `packages/contracts/src/embedded-editors.ts` — Preserved the renderer request and byte reply.
- `packages/contracts/src/editor-address.ts` — Preserved selectors and sheet name validation at the wire boundary.
- `packages/contracts/src/office.ts` — Preserved the Library artifact metadata shape at the plugin boundary.
- `features/library-media/src/adapters/office-exports.ts` — Adapted MIME validation and chat linkage to the shared artifact port.

## Note row schema and document writeback

Source revision `3a25fae8f9ef227f9a6f079739b4bf3060a94f29`.

- `features/notes-office/src/adapters/notes-migration.ts` — Preserved legacy schema for new host setup and conformance fixtures.
- `features/views-design/src/adapters/views/embedded.ts` — Preserved checked Markdown writeback and distinct editor and note revisions.

- `features/notes-office/src/core/notes-i18n.ts` — Extracted the Spanish notes catalog for host locale composition.
- `features/notes-office/src/core/stickies-i18n.ts` — Extracted the Spanish sticky catalog for host locale composition.
- `features/notes-office/src/react/TaskArtifactDraft.tsx` — Retained the Markdown task draft editor with injected revision-bound task mutation and editor hooks.

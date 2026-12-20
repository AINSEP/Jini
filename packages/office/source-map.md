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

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
| `features/views-design/src/tools/views/embedded-tools.ts` | `3a25fae8f9ef227f9a6f079739b4bf3060a94f29` | Project document reads and edits, keep run-owned suggestion saves, and pass source revision preconditions to export publication. |

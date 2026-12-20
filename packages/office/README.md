# @jini-ai/office

Host-neutral Office contracts for editing, persistence and file publication. Import only the piece you need.

```ts
import type { Workbook } from '@jini-ai/office/spreadsheets';
```

| Subpath | Contents |
| --- | --- |
| `/docs` | Document model name |
| `/slides` | Slide deck model name |
| `/spreadsheets` | Workbook model name |
| `/pdf` | PDF model name |
| `/export` | File and chart-image values, artifact publication, host file delivery |
| `/notes` | Note model name |
| `/stickies` | Sticky model name |
| `/storage` | Opaque references, revisioned storage and history, unit of work, source writeback, blobs and coded errors |
| `/testing` | In-memory fixtures for storage, artifact publication, source writeback and delivery |

The package exposes subpaths only. The model names are placeholders for later Office units. All entries are universal and independently importable.

Hosts bind their own identifiers to `OfficeRef` at their storage or transport boundary. A revisioned store commits row and history changes together. For a change that spans entities, use `OfficeUnitOfWork.transact` and enlist each store with `tx.store(entity)`. Bind source writeback to the active transaction when it accompanies a document edit.

Supply `ifMatch.destination` for artifact publication. Use a revision to replace an existing artifact or `null` to create one. Supply `ifMatch.source` with the source ref and its `expectedRevision` when the bytes derive from a saved source. Publication checks the revisions inside the transaction and commits the whole batch together. Hosts deliver downloads through `FileDelivery`.

The in-memory fixture stores structured-cloneable data and assigns revision 1 at creation. Compare-and-swap and trash changes increment revisions. Enlist related writes using the transaction handles the callback receives. The fixture reads committed state through the outer store and serializes top-level transactions. Use the enlisted stores for reads and writes during a transaction.

## Styling

This package currently ships contracts and fixtures. CSS will ship with future Office components, with three levels of customization.

1. Each piece ships its default CSS as a separate, optional import, such as `@jini-ai/office/spreadsheets/styles.css`. JavaScript never injects the stylesheet.
2. Default styles read only `--jini-office-*` CSS custom properties for theme values, with fallbacks to the shared Jini tokens. Hosts can restyle the defaults by overriding those variables.
3. Components expose stable class names and data attributes and work without Jini CSS. Hosts can omit the default stylesheet and style everything from scratch. Inline styles are limited to computed geometry.

## Documents

Use the @jini-ai/office/docs entry point to convert Markdown to HTML, convert HTML
back to Markdown, read heading sections, and apply document content patches.
Section numbering starts at one. An insert after section zero prepends content.
Selections carry editor coordinates and exact text. The headless rewrite finds
a unique occurrence within one text block using that text.

Hosts can opt into @jini-ai/office/docs/styles.css. Apply the
jini-office-docs class to the wrapper and jini-office-docs-surface to the
editable or preview surface. The wrapper accepts data-paged, data-paper,
data-orientation and data-margin. The CSS reads Office custom properties
and falls back to shared Jini tokens.

## PDF

Import `@jini-ai/office/pdf` for PDF result types and editor ports. Select the browser PDF.js worker, Node engine, or standalone pdf-lib engine through the optional adapter subpaths. The browser receives worker creation and runtime assets from its host. Hosts may pass the file processor's `viewerPdfText` through the text-reader hook and provide `adaptPdfMerger(mergePdfs)` as the Node engine's merge port. For page images, pass the file processor's `openPdfRaster` into `createPdfPageReader`.

The signing adapter accepts an injected draft repository and file library. The compatibility SQLite adapter reads the existing draft, appearance and audit tables. Use the same transaction for signed-copy metadata, chat links, the draft revision and its audit record. Use `createPdfToolRegistry` to publish agent-visible definitions through the existing Jini executor. The host transports user approvals and native renderer results. Theme the PDF page through `--jini-office-pdf-*` variables or provide your own stylesheet. The bundled defaults are available as the separate `@jini-ai/office/pdf/styles.css` import.

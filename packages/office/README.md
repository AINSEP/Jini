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

The package exposes subpaths only. Headless Office contracts are independently importable. Engine and file adapters have separate opt-in subpaths.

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

## Spreadsheets

Import `@jini-ai/office/spreadsheets` for the sparse workbook model, A1 range operations,
and a workbook service backed by a host `RevisionedStore`. The browser grid, formula
engine, file codec, and SQL engine are separate subpaths under `spreadsheets`.
Install the optional peers required for the adapters selected by the host.

- `spreadsheets/xlsx` provides `createNodeSheetCodec` and `encodeWorkbook` for CSV/XLSX. Pass the file processor’s `readXlsx`, `xlsxExporter.write`, and `detectCsvDelimiter` as host bindings.
- `spreadsheets/univer-calc` provides headless formula calculation.
- `spreadsheets/univer` mounts the selected workbook in a browser.
- `spreadsheets/duckdb` adapts the existing Spreadsheets plugin's SQL engine. Pass the result of its `createDuckDbAnalysis()` as the query binding.
- `spreadsheets/tools` provides frozen tool inputs, IDs, and host adapters.
- `spreadsheets/styles.css` and `spreadsheets/univer.css` opt into the default chrome
  and engine structural/palette styles, respectively. Use
  `--jini-office-spreadsheets-grid-*` variables and the grid and portal data hooks
  to control appearance.

The Office plugin's spreadsheet fragment is available at
`@jini-ai/agent-plugins/office/spreadsheets`. Mount it with the host's authenticated
editor bridge and supply a lazy grid loader for editing. Library selection, file
delivery, chart rendering, assistant focus, localization, and appearance are
injected through the page's mount options.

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
| `/storage/sqlite` | Opt-in Node SQLite and object-store adapter |
| `/testing` | In-memory fixtures and shared storage conformance suites |

The package exposes subpaths only. Headless Office contracts are independently importable. Engine and file adapters, including the Node-only SQLite adapter, have separate opt-in subpaths.

The Notes views (`/notes/react`) take a Markdown editor through their `RichTextEditor` port. Use `RichTextEditor` from `@jini-ai/canvas/document-editor`, with its stylesheet `@jini-ai/canvas/document-editor/style.css`.

Hosts bind their own identifiers to `OfficeRef` at their storage or transport boundary. A revisioned store commits row and history changes together. For a change that spans entities, use `OfficeUnitOfWork.transact` and enlist each store with `tx.store(entity)`. Bind source writeback to the active transaction when it accompanies a document edit.

Supply `ifMatch.destination` for artifact publication. Use a revision to replace an existing artifact or `null` to create one. Supply `ifMatch.source` with the source ref and its `expectedRevision` when the bytes derive from a saved source. Publication checks the revisions inside the transaction and commits the whole batch together. Hosts deliver downloads through `FileDelivery`.

The in-memory fixture stores structured-cloneable data and assigns revision 1 at creation. Compare-and-swap and trash changes increment revisions. Enlist related writes using the transaction handles the callback receives. The fixture reads committed state through the outer store and serializes top-level transactions. Use the enlisted stores for reads and writes during a transaction.

## Slides

Bind one deck store to each workspace. Apply `slidesMigrations` in order with your
host migration runner, recording each migration ID and running each step in a
transaction. Use the slug migration's `apply(port)` in that transaction to
support databases that already have a slug column. For hosts without a migration
runner, use `ensureSchema(port)`. Pass `trash` to delegate revision-checked deck
removal to the host's active-storage and trash implementation.
Existing decks, aliases and review markups migrate to workspace `default`.

```ts
import { ensureSchema, openSlideDecks, openSlideMarkups } from '@jini-ai/office/slides/sqlite';

const { port, workspaceId, notifyDecksChanged } = hostSlides;
ensureSchema(port);
const decks = openSlideDecks({ port, workspaceId, changed: notifyDecksChanged });
const markups = openSlideMarkups({ port, workspaceId });
```

`SlidesSqlitePort` uses the shared synchronous SQLite contract's `exec` and
prepared statement `all`, `get` and `run` methods. A host can supply its
better-sqlite3 connection or use `openNodeSqlite` from `@jini-ai/db/sqlite`
as the optional Node adapter. Existing `openSlideDecks({ db, changed })` and
`openSlideMarkups(db)` calls still initialize the schema and use `default`.

PowerPoint export of HTML slide decks places native text boxes over a picture of
each slide. Charts, drawings and special text effects stay in the picture, along
with the rest of their text block. A custom `SlideCapture` needs the optional
`separateText` method for editable text; without it each slide is one picture.

To delete a saved deck, call
`decks.deleteDeck({ deckId, workspaceId, expectedRevision })`. A revision
mismatch throws an `OfficeError` with code `stale-delete-revision`. The delete
removes the deck, its history, its aliases and its review markups together.

The React editor shows **Delete deck** when `OfficeBridge.deleteDeck` is
provided. Bind that method to the active workspace in the host. Pass
`onRequestDelete` to `SlidesPage` or `DeckEditor` to show an approval card.
The editor invokes the host delete method only when the callback resolves to
`true`, using the revision shown when deletion was requested. If the callback
is omitted, the editor invokes the configured delete method directly.

Closing the editor with an unsaved slide saves it. Set `OfficeBridge.onLeaveSave`
to receive that save as a promise and the deck's `id` and `title`. The promise
rejects with the original error, or after ten seconds. Without it, `SlidesPage` shows a failed save itself; a host that renders only `DeckEditor`
should set it.

### Slides editor (React)

`@jini-ai/office/slides/react` needs React 19. Import the stylesheet once; hosts
set the page background and may override the `--jini-office-slides-*` variables.
The smallest setup needs a deck bridge (`decks.request`, `decks.onChanged`) and an
`invoke` function for `deck.open` and `deck.present`. `createDocumentsUi` supplies
everything else, including SVG icon buttons. Create it once, outside render.

```tsx
import '@jini-ai/office/slides/styles.css';
import { createDocumentsUi, SlidesPage } from '@jini-ai/office/slides/react';

const { decks, invoke } = hostSlides;
const ui = createDocumentsUi({ decks, invoke });

export const Slides = () => <SlidesPage ui={ui} bridge={{ decks }} />;
```

Pass `overrides` to replace any default, such as `{ overrides: { IconButton } }`.
A host `IconButton` receives a translated `label` and a Remix icon name: draw the
icon and keep the label as the accessible name. Add `library`, `sheets` and
`deleteDeck` to the bridge to enable file pickers, chart sources and deck deletion.

#### Rearrange the parts

Children of `DeckEditor` replace the default layout. Dialogs, the presenter,
errors and file drop stay in the editor. Children render once the deck has loaded.

```tsx
import {
  DeckEditor, DeckFilmstrip, DeckInspector, DeckStage, DeckStatus, DeckToolbar, type DocumentsUi, type OfficeBridge,
} from '@jini-ai/office/slides/react';

export function Editor({ ui, bridge, id }: { ui: DocumentsUi; bridge: OfficeBridge; id: string }) {
  return <DeckEditor ui={ui} bridge={bridge} id={id}>
    <DeckToolbar buttons={['present', 'undo']} menu={['exportPdf', 'exportPptx']}>
      <button type="button">Share</button>
    </DeckToolbar>
    <div className="jini-office-slide-workspace">
      <DeckFilmstrip />
      <DeckStage />
      <DeckInspector><DeckStatus /></DeckInspector>
    </div>
  </DeckEditor>;
}
```

- `DeckToolbar` draws two rows. The menu row has the deck title, File, Edit and Insert, the
  save state, the details button and `menuRowButtons`, the host's own small icon buttons. The
  File menu lists only the exports and delete that `buttons` and `menu` offer. The tool row never
  wraps; tools that do not fit move into "More tools".
- The details button shows and hides `DeckInspector`. Below 720px the panel lies over the slide
  and starts closed. An arrangement without `DeckToolbar` has no button, so the panel stays.
- `DeckToolbar` contains `DeckTitle` (All decks link and rename), `DeckThemeControl`
  (theme picker, or the style and markup tools of an HTML deck) and
  `DeckExportMenu`. A layout without the toolbar should render the parts it still needs.
- Keep `DeckStatus` somewhere: it holds the Save and Discard buttons of a draft.
- `buttons` and `menu` take `DeckActionId` values: `addSlide`, `moveUp`, `moveDown`,
  `duplicateSlide`, `removeSlide`, `undo`, `fullscreen`, `exportPptx`, `exportPdf`,
  `exportPng`, `present`, `rename`, `deleteDeck`. Unknown, repeated and unavailable
  ids are not drawn.
- With `SlidesPage`, pass the arrangement as its `editor` prop.

#### Build your own screen

`useDeckEditor()` works in any component inside `DeckEditor`. Each action checks
the draft, pending and deck state when it runs.

```tsx
import { DeckEditor, DeckStage, useDeckEditor, type DocumentsUi, type OfficeBridge } from '@jini-ai/office/slides/react';

function Controls() {
  const { deck, slideIndex, selectSlide, draft, saveSlide, actions, canRun, pending } = useDeckEditor();
  return <nav>
    {deck.slides.map((slide, index) => <button type="button" key={slide.id} disabled={index === slideIndex}
      onClick={() => selectSlide(slide.id)}>{index + 1}</button>)}
    <button type="button" disabled={!canRun('addSlide')} onClick={() => void actions.addSlide()}>New slide</button>
    <button type="button" disabled={!canRun('present')} onClick={() => void actions.present()}>Play</button>
    {draft && <button type="button" disabled={pending || draft.stale} onClick={() => void saveSlide()}>Save</button>}
  </nav>;
}

export function CustomEditor({ ui, bridge, id }: { ui: DocumentsUi; bridge: OfficeBridge; id: string }) {
  return <DeckEditor ui={ui} bridge={bridge} id={id}><Controls /><DeckStage /></DeckEditor>;
}
```

#### The packaged plugin page

The Slides page of the Office agent plugin bundles its own React, so these parts
and hooks are for hosts that import `@jini-ai/office/slides/react`. Its
`mountSlides` accepts `toolbar: { buttons, menu }`. In `ui`, override only members
that call no React hooks, such as `Glyph`, `composeForAssistant`, `pageEntity` or
an `IconButton` without hooks.

## SQLite and object storage

Install the optional `kysely` peer to use the adapter. Pass a SQLite kernel with an owned transaction runner and a private object store. The example uses `@jini-ai/db` for both the kernel and its transaction boundary. The host owns both lifecycles and can reopen with the same database and object-store root.

```ts
import { withOwnedKernelTransaction } from '@jini-ai/db/kernel';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { openNodeSqlite } from '@jini-ai/db/sqlite';
import { createSqliteOffice } from '@jini-ai/office/storage/sqlite';
import { createLocalFsObjectStore } from '@jini-ai/platform/object-store';

const source = openNodeSqlite('office.sqlite');
const kernel = sqliteKernel({ source });
const objects = createLocalFsObjectStore({ rootDir: 'office-objects' });
const storage = {
  ...kernel,
  transact: <T>(work: () => Promise<T>) => withOwnedKernelTransaction({ kernel, work }),
};
const office = await createSqliteOffice({ kernel: storage, objects });
await office.flushCleanup();
```

Use `createSqliteUnitOfWork<Rows>(storage)` for typed domain stores on the same kernel. The combined factory reserves the `artifact` entity and checks source revisions against the `source` entity. Within an Office transaction, use its enlisted store handles. The SQLite adapter persists V8-serializable row values and history snapshots, including typed arrays and ordinary JavaScript object graphs.

Artifact saves stage object bytes first. A single SQLite transaction checks the source and destination revisions, publishes blob references and metadata, and records cleanup for replaced objects. Soft trash retains bytes for restore. The cleanup queue persists across reopen and `flushCleanup()` retries provider deletions. With the standalone blob port, call `publish` or `discard` for every completed stage you own.

The `/testing` entry exports `testRevisionedStoreConformance`, `testOfficeBlobStoreConformance` and `testOfficeArtifactsConformance`. Pass your test runner's `{ describe, it, expect }` and a factory that returns fresh storage for each case.

## Styling

Office components ship their CSS with three levels of customization.

1. Each piece ships its default CSS as a separate, optional import, such as `@jini-ai/office/spreadsheets/styles.css`. JavaScript never injects the stylesheet.
2. Default styles read only `--jini-office-*` CSS custom properties for theme values, with fallbacks to the shared Jini tokens. Hosts can restyle the defaults by overriding those variables.
3. Components expose stable class names and data attributes and work without Jini CSS. Hosts can omit the default stylesheet and style everything from scratch. Inline styles are limited to computed geometry.

## Shared editor toolbar

Use `ToolRow` and `IconButton` from `@jini-ai/office/editor-toolbar` and import
`@jini-ai/office/editor-toolbar.css` for the default theme. Pass translated
`label` and `moreLabel` props. List controls in `items` with stable keys, and use
`separator: true` between groups. Put actions that must stay visible in `trailing`.
Mark popup content with `data-toolbar-popup` so it keeps its own keyboard behavior.

A tool that moves into or out of "More tools" is remounted, which would close a
dialog drawn inside its `node` and lose what was typed. Give the item's `dialog`
(a `ReactNode`) instead and keep its open state above `ToolRow`. The row draws it
beside the toolbar, where it stays while the tool moves. Use a modal `<dialog>`
or fixed positioning, and keep the item in `items` while the dialog is open.

```tsx
const [open, setOpen] = useState(false);
const note = {
  key: 'note',
  node: <IconButton label="Add note" onClick={() => setOpen(true)}>…</IconButton>,
  dialog: open && <NoteDialog onClose={() => setOpen(false)} />,
};
```

Tab enters the tool row once. Use Left, Right, Home and End to move between
tools. For a native text input or select, hold Alt with those keys to move
between tools while preserving the control's editing keys.

## Documents

The document entry points (`/docs`, `/docs/docx` and `/docs/print`) need four
libraries that the other entry points do not, so they are optional peers. Add
them when you use documents:

```sh
npm install linkedom@^0.18.15 marked@^17.0.6 sanitize-html@^2.18.2 turndown@^7.2.5
```

`/docs/docx` also needs `jszip`.

Without one of them, loading a document entry point fails with an error that
names the missing package.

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

### Docs editor

`mountEditor` and `WordProcessor` draw a menu row (File, Edit, Insert), a one-row toolbar, rulers,
the page and a word count. Import `@jini-ai/office/docs/styles.css`, and `katex/dist/katex.min.css`
for equations. Colours come from the `--jini-*` tokens (`bg`, `canvas`, `page`, `border`,
`control-border`, `primary`, `accent-soft`, `accent-strong`, `muted`, `text`, `link`, `hover`,
`input-fill`, `panel-bg`, `radius-sm`, `radius-md`, `shadow-lg`).

A host wires what it can do through `chrome`, and calls `setChrome` when that changes. An action
left out is not drawn. The fields are `status`, `undoSaved`, `save`, `suggestion`, `details`,
`importFile`, `exportFile`, `printPreview`, `rename`, `duplicate`, `trash` and `slot`.
Pass `mentions` (names offered after `@`) to offer mentions, and `twitchParent` when the page's own
domain is not the one Twitch should play on. A saved Twitch address keeps the domain it was added on.

Videos load only from the YouTube no-cookie player and the Twitch players, so a host's content
security policy needs those frame origins, and `media-src` for the HTTPS audio it allows.
Word, PDF and Markdown downloads write a video or sound as a link, an equation as its LaTeX source
and a collapsible section as a bold title with its text.

The optional peers of `docs/tiptap` are listed in `package.json`. The drag handle needs TipTap's
collaboration and Yjs packages installed; no collaboration is turned on.

### Formatting and pictures

Document text returned by `doc.read` is plain. Pass `formatting: true` for a list of styled blocks
(fonts, sizes, colors, highlight, bold, italic, underline, strike, alignment, spacing, indent and
picture descriptions). The list is bounded; `formattingTruncated` says when entries were left out,
and `section` narrows it to one numbered section.

`doc.replace_section` and `doc.rewrite_selection` carry pictures, fonts, sizes, colors, highlight,
underline and, for a section, alignment, spacing and indent into the new content wherever it does not
set its own. Blocks are matched by identical text, then by position among blocks of the same kind.
The command result lists what could not be kept in `formattingLost`. Set `keepFormatting: false`
to use the supplied formatting. Section rewrites retain omitted tables; set
`removeTables: true` to delete the ones the new Markdown leaves out. `patchDocument` takes a
fourth `report` callback for hosts that apply patches themselves.

`registerDocImageCommand` adds `doc.insert_image` when the host provides `readImage`.
The command takes an absolute HTTPS image URL up to 2048 characters in `source` and the
current document `revision`. Set `placement` to `top` (the default), `after_section`,
or `append`. With `after_section`, set `afterSection` to a section number from
`doc.read`. The host checks access and returns the image bytes. The command accepts
PNG, JPEG, GIF and WebP up to 10 MiB.

## PDF

Import `@jini-ai/office/pdf` for PDF result types and editor ports. Select the browser PDF.js worker, Node engine, or standalone pdf-lib engine through the optional adapter subpaths. The browser receives worker creation and runtime assets from its host. Hosts may pass the file processor's `viewerPdfText` through the text-reader hook and provide `adaptPdfMerger(mergePdfs)` as the Node engine's merge port. For page images, pass the file processor's `openPdfRaster` into `createPdfPageReader`.

For scanned PDF review, supply the page reader with the host's local OCR implementation. Call
`pdf.find_text` with `includeOcr: true` and omit `query` to extract words from image-only pages.
Each OCR word includes its one-based page, normalized top-left bounds, and confidence when
the reader provides it. Pass `includeLines: false` when the review needs only text. Inspect
`ocr-skipped` results to find pages that could not be read, including when no OCR reader
is connected.

The signing adapter accepts an injected draft repository and file library. The compatibility SQLite adapter reads the existing draft, appearance and audit tables. Use the same transaction for signed-copy metadata, chat links, the draft revision and its audit record. Use `bindPdfToolCommands` to publish agent-visible definitions through the existing Jini executor. The host transports user approvals and native renderer results. Theme the PDF page through `--jini-office-pdf-*` variables or provide your own stylesheet. The bundled defaults are available as the separate `@jini-ai/office/pdf/styles.css` import.

### Host limits

| Option | On | Default |
|---|---|---|
| `maxPdfBytes` | `createPdfLibrary`, `registerPdfCommands` | 64 MiB |
| `maxPageCountBytes` | `registerPdfCommands` (larger PDFs list without a page count) | 16 MiB |
| `imageLimits.width`, `imageLimits.height` | `createPdfSigning`, `createAsyncPdfSigning` | 4096 pixels |
| `imageLimits.bytes` (decoded PNG size) | `createPdfSigning`, `createAsyncPdfSigning` | off |
| `maxFields` (fields per signing document, can only lower the built-in 200) | `createPdfSigning`, `createAsyncPdfSigning` | off |
| `maxFindTextChars` (`pdf.find_text`, agents and people) | `registerPdfCommands` | off; agents are still cut at 32,000 characters |
| `signaturePromptTimeoutMs` (`pdf.create_signature` chat choice and viewer) | `registerPdfCommands` | off |

Agent calls to `pdf.inspect`, `pdf.fill`, `pdf.merge`, `pdf.split` and `pdf.extract` always require a chat run.

### Document adapters

- `@jini-ai/office/docs/docx` reads editable DOCX HTML, legacy Word text, Markdown and UTF-8 plain text, and writes DOCX bytes.
- `@jini-ai/office/docs/print` produces PDF bytes and HTML or Markdown downloads.
- `@jini-ai/office/docs/tiptap` exports the browser editor and its imperative mount adapter.
- `@jini-ai/office/docs/styles.css` supplies optional document and editor styles.

Provide the file processor to these adapters from the host.

```ts
import { bindDocx } from '@jini-ai/office/docs/docx';
import { bindPrint } from '@jini-ai/office/docs/print';
import { readDocxHtml, readWordText } from '@jini-ai/file-processor/read/docx';
import { docxExporter } from '@jini-ai/file-processor/write/docx';
import { pdfHtmlExporter } from '@jini-ai/file-processor/write/pdf/html';

const { importWord, exportDocx } = bindDocx({ readDocxHtml, readWordText, docxExporter });
const exportPrint = bindPrint({ pdfHtmlExporter });
```

DOCX import maps the final Word section's paper size, orientation and margin to
the editor's document-wide page preset. It imports default repeating regions as
paragraph text and keeps explicit page breaks in the editable body.

Agent document edits apply directly by default. Set
`DocCommandHost.suggestAgentEdits` to `true` to record edits to saved documents
as suggestions and review them in the editor. Save and export use the current
document text and report `pending` and `pendingSuggestions`, respectively.

### Dependency overrides

linkedom 0.18.15 brings in an affected domutils version through htmlparser2 10. This package always
installs linkedom, so override domutils in your app until linkedom moves to htmlparser2 12.

For npm, merge this into your app's root `package.json`:

```json
{
  "overrides": {
    "htmlparser2": { "domutils": "^4.1.0" }
  }
}
```

For pnpm, merge it into the root `pnpm-workspace.yaml`:

```yaml
overrides:
  'htmlparser2>domutils': ^4.1.0
```

The override needs Node 20.19 or later, or 22.12 or later, because domutils 4 is an ES module.
Reinstall to update your lockfile. Advisories: [GHSA-42h4-gpjh-8xhf](https://github.com/advisories/GHSA-42h4-gpjh-8xhf),
[GHSA-67qx-9g9r-35qr](https://github.com/advisories/GHSA-67qx-9g9r-35qr),
[GHSA-qx47-vpjg-465w](https://github.com/advisories/GHSA-qx47-vpjg-465w),
[GHSA-f3vc-4w2g-4762](https://github.com/advisories/GHSA-f3vc-4w2g-4762),
[GHSA-5pwf-qwq7-cwxj](https://github.com/advisories/GHSA-5pwf-qwq7-cwxj),
[GHSA-pvqx-4ghw-x6gp](https://github.com/advisories/GHSA-pvqx-4ghw-x6gp).

pptxgenjs 4.0.1 declares an affected image-size version. If you install the PowerPoint peer,
override image-size in your app. pptxgenjs does not load
image-size, so the override changes no output.

For npm, merge this into your app's root `package.json`:

```json
{
  "overrides": {
    "pptxgenjs": { "image-size": "^2.0.3" }
  }
}
```

For pnpm, merge it into the root `pnpm-workspace.yaml`:

```yaml
overrides:
  'pptxgenjs>image-size': ^2.0.3
```

Reinstall to update your lockfile. Advisories: [GHSA-5p2g-fcmc-qvqq](https://github.com/advisories/GHSA-5p2g-fcmc-qvqq),
[GHSA-w3rx-r6r6-pgpr](https://github.com/advisories/GHSA-w3rx-r6r6-pgpr).

## Spreadsheets

Import `@jini-ai/office/spreadsheets` for the sparse workbook model, A1 range operations,
and a workbook service backed by a host `RevisionedStore`. The browser grid, formula
engine, file codec, and SQL engine are separate subpaths under `spreadsheets`.
Install the optional peers required for the adapters selected by the host.

- `spreadsheets/xlsx` provides `createNodeSheetCodec` and `encodeWorkbook` for CSV/XLSX. Pass the file processor’s `readXlsx`, `xlsxExporter.write`, and `detectCsvDelimiter` as host bindings. Preserve the original file on duplication if the import fell back to a grid without cell styles. Conditional formatting and data validation remain at their original coordinates after structural edits.
- `spreadsheets/univer-calc` provides headless formula calculation.
- `spreadsheets/univer` mounts the selected workbook in a browser.
- `spreadsheets/sql` defines the engine-neutral `WorkbookSqlEngine` port.
- `spreadsheets/sqlite` is the default Node adapter. Install the optional `better-sqlite3` peer and pass `createWorkbookSqliteAnalysis()` as `analysis` when calling `createSheets`.
- `spreadsheets/tools` provides frozen tool inputs, IDs, and host adapters.
- `spreadsheets/styles.css` and `spreadsheets/univer.css` opt into the default chrome
  and engine structural/palette styles, respectively. Use
  `--jini-office-spreadsheets-grid-*` variables and the grid and portal data hooks
  to control appearance.

SQLite queries run against an isolated in-memory table named `sheet`. Use the
quoted column names from `sheet.inspect` and SQLite SQL. Boolean cells use SQLite
integers and direct projections return booleans. The adapter honors the caller's
row limit and abort signal. Hosts can set `sheetLimits.queryRows`, `sheetLimits.saveRows`,
and `sheetLimits.sqlChars` on `createSheets`. Each limit defaults to unlimited.
A missing peer produces `missing-better-sqlite3` with installation instructions.

### Converting grids saved by an earlier adapter

`convertSavedGrid({ grid, keys }, { original })` turns the JSON of a grid engine `IWorkbookData`
saved by a host's own earlier adapter into a Jini grid. The host names its own `custom` keys:

```ts
const grid = convertSavedGrid({ grid: saved, keys: {
  layout: 'acmeLayout', stylesOmitted: 'acmeStylesOmitted', origin: 'acmeOrigin',
} });
```

| Saved input | Jini grid |
| --- | --- |
| workbook `custom[layout]: true` | `custom.xlsxLayout: 1`, `custom.xlsxResidual` |
| workbook `custom[stylesOmitted]: true` | `custom.xlsxStylesOmitted: true` |
| cell `custom[origin]: [row, column]` (zero-based source position) | `cell.custom.xlsx: [row, column, residualId]` |

Cell styles (`cell.s`, shared id or inline), `styles`, `columnData`, `rowData`, `mergeData`,
worksheet ids, resources and unknown keys are kept as they are. A grid with none of the host keys is
returned unchanged, so converting twice is safe. A host key with an unexpected value throws
`invalid-data` naming the key, tab and cell.

XLSX export from the original file reads borders, theme colors and other properties the grid cannot
show from that file, by tab name. To keep them when a tab is renamed later, pass the loaded ExcelJS
workbook of the original file as `original`. Properties the grid can show (font, fill color,
alignment, wrap and number format) always come from the saved `cell.s`.

The Office plugin's spreadsheet fragment is available at
`@jini-ai/agent-plugins/office/spreadsheets`. Mount it with the host's authenticated
editor bridge and supply a lazy grid loader for editing. Library selection, file
delivery, chart rendering, assistant focus, localization, and appearance are
injected through the page's mount options.

Wrap a document, deck or workbook port once per editing session with
`withOfficeUndo(port, { record: change => stack.push(change) })` from
`@jini-ai/office/storage`. Each successful edit that advances the revision
supplies the edit input, saved revision and an async `undo()` method. The host
owns the stack. Await the latest change's undo before removing it from the
stack. Replay uses the editor's history and can refuse stale or protected
changes. Keep the callbacks in memory and let `record` return without throwing
because the editor has already committed the edit.

For an authorized native spreadsheet save, call
`workbooks.edit(input, { allowProtectionChanges: true })` with a
`sheet.capture` patch. Set the option in trusted host code after checking
the editor's grant. It permits sheet and range rule changes on direct saves.
The current rules still protect cell contents during that save.

Saved grid protection rules apply to spreadsheet edits and history restores. Checks cover
the affected worksheet, cells, and row or column operations. Headless commands use the
saved rules as read-only restrictions because they have no live editor collaborator grant.

Spreadsheet hosts can pass `sheetLimits` to `createWorkbookPort` (editor
workbooks), `createSheets` (file and query operations), and
`SpreadsheetToolHost` (tool range reads). Defaults support
1,048,576 rows, 16,384 columns, and a 6,000,000-byte saved grid
(`gridBytes`). If an XLSX layout cannot fit even without styles, import
keeps the worksheet values and retains the original file as the export template.

The following additional settings are optional and have no Office defaults.

| Settings | Scope |
| --- | --- |
| `fileBytes` | Bytes in a CSV or XLSX file |
| `zipEntries`, `expandedZipBytes` | Entries and total expanded bytes in an XLSX archive |
| `tabs` | Worksheet tabs per workbook |
| `readCells` | Cells per range read, including empty cells |
| `charts`, `chartRows` | Charts per workbook and rows in one chart's data range |
| `cells`, `cellChars`, `formulaChars` | Cells and cell text or formula length |
| `queryRows`, `saveRows`, `sqlChars` | Query and save result rows and SQL length |

Limit errors use `invalid-range` with the configured limit and a way to proceed.

## Spreadsheet page

`@jini-ai/office/spreadsheets/univer` mounts the grid with sort, filter, find and replace, links, comments, notes, conditional formats,
validation, pictures, tables and row and column highlighting. Import the required engine stylesheet
`@jini-ai/office/spreadsheets/univer.css` before mounting. Use
`@jini-ai/office/spreadsheets/styles.css` for the optional page chrome.

Give the mount container the `jini-office-spreadsheets__surface` class. If your host places grid popups
in a separate portal, add `data-office-spreadsheets-portal` to that portal's root and give it the same
`data-color-scheme` and `--jini-*` theme tokens as the grid surface.

Use `grid.csv()` to export UTF-8 CSV bytes for the active tab, with committed on-screen edits and
display formatting. Call `await grid.finishEditing({})` first to include an edit still in progress.
The CSV omits hidden rows and columns and escapes text that could be interpreted as a formula.
Keep `grid.capture()` and pass it as the `restore` option on the next mount to recover unsaved work.
The mounted grid's `xlsxStylesOmitted` flag reports when imported cell styles were left out.

`@jini-ai/office/spreadsheets/react` draws the File, Edit and Insert menu row (`SheetMenuRow`, or `mountSheetMenuRow` for a page without
React). Pass the grid's `run` and only the actions the host can perform: `exportXlsx`, `exportCsv`, `importFile`, `rename`, `duplicate`,
`trash`, `addChart`, `undoSaved` and `details`. The packaged agent-plugin page does this when given `loadChrome` and `fileActions`
(`rename`, `duplicate`, `trash`, `import`).

A host with its own export button shows the `warnings` from `WorkbookPort.export`, or the grid's `exportWarnings()`. `sheet.export` is
registered only when the tool host supplies `exportFile`. `sheet.remove_feature` and `sheet.trash` ask for delete approval.


### Electron upgrade checks

Build the Office package and run `tests/smoke-electron-capture.mjs` with the
Electron binary pinned by the desktop host. Run it on a display or a virtual
display in Cloud. The check starts Electron and verifies both an offscreen
slide image and PDF output. Electron 44 and later require macOS 13 or later.

Before landing an Electron upgrade in a desktop host, build the packaged
application and smoke-test its launch in Cloud CI. The render check exercises
the shared capture adapter. The packaged launch checks the host's own
dependencies and runtime wiring.


### Saved history retention preview

`previewHistoryRetention` from the storage entry point reports candidates without modifying history.
The suggested policy keeps every save for one day, then the last save per UTC day for 90 days.
It also protects the newest 20 entries, named entries, and revisions explicitly protected by the
host. Supply a policy to preview other retention windows. An entry without a reliable save time
remains protected. New spreadsheet history entries record their save time.

A host can use this preview when asking the owner to choose retention. The storage adapter does
not apply the policy automatically.

Hosts can register `historyRetentionDefinitions` under `historyRetentionNamespace`
to record the owner's choice and expose it through their existing settings tools and
revision log. Bind `historyRetentionConfirmation` to the agent settings write gate
so changes require visible owner approval. The suggested policy starts disabled.

The SQLite adapter exposes `pruneSqliteOfficeHistory` for a host to apply the selected
policy to a document. Bind its approval callback to the owner's visible confirmation
card and pass any live undo revisions as protected. A declined card leaves history
intact. A document edit or changed history during review requires new approval.

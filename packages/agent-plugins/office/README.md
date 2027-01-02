# Office

Office ships one page fragment and a workspace-bound read tool group for Docs and
Spreadsheets. The other groups reserve page and adapter entry points. Hosts
provide the editors, presenter, viewer, signing UI and other piece adapters as
they adopt them.

## Mount a page

Serve `/api/agent-plugins/pages/office` with
`@jini-ai/http-kit/agent-plugin-pages`. Use `readAgentPluginHtmlFragment` and
`readAgentPluginAsset` from `@jini-ai/agent-plugins/html-fragment` for the
manifest entry and its declared assets. Use the host's current user session to
authorize the workspace and invoke plugin tools.

Mount the returned fragment and import its declared `ui/office.js` URL.
Pass its `.jini-office` section to `mountOffice`. In a bundler, the same
entry lives at `@jini-ai/agent-plugins/office/ui/office.mjs`.

```js
const office = mountOffice({ root, invoke }, {
  locale,
  translate,
  initial: { piece: 'docs' },
  loaders: { docs: () => import('./office-docs-adapter.js') },
});
await office.ready;
await office.open('docs', 'editor', { ref });
office.destroy();
```

A loader receives `{ route, signal }` and returns an adapter with
`mount({ root, route, signal, locale, t, invoke, open })`. Mount may return a
cleanup function, synchronously or asynchronously. Use the abort signal for
pending work. The route includes the piece, view and optional host-owned params.
`open` works within the mounted fragment so the host can own the URL. A missing
loader renders a coded status at the page boundary. Pass `disabledPieces`
to omit pieces from the shell or supply the initial route used by the host.

A page that closes with unsaved edits saves them. An adapter passes that save, a
promise that rejects with the original error, to `onLeaveSave(saving, { id, title })`
in its mount input. Opening the same piece again waits for it, for at most ten
seconds. A failed save shows at the top of the Office page, or goes to
`onSaveFailed({ piece, code, message, id, title })` when the host passes one to
`mountOffice`; `id` and `title` are missing when the page did not name its file.
`OFFICE_SAVE_TIMEOUT` means the save was still running, so it may have worked.
Slides, Docs and Spreadsheets all do this. Their save must outlive the page, so do
not tie it to a signal that aborts when the page closes. A document that changed
elsewhere fails with `revision-conflict` instead of being overwritten.

Closing or reloading the browser tab, or closing the app window, with unsaved
edits is refused once (`beforeunload`) and the save starts at once. An adapter
takes part with `guardClose({ unsaved(), version(), save() })` from its mount
input, which returns a function that removes the guard. `version()` changes with
each edit, and `save()` settles when the save has ended. A browser shows its
"leave page?" prompt; a desktop window just stays open. If that save fails, or
takes longer than ten seconds, the next attempt to close goes through, until
there is a new edit. A save left running by an earlier page also holds the window.
In Spreadsheets, an open cell counts as unsaved even before anything is typed.

For PDFs, import `loadPdfPage` from the declared `pdf/page.js` asset and set
`loaders.pdf` to `() => loadPdfPage({ transport, library, ui })`. The adapter lazily
loads the PDF page and delegates links between the list, viewer and signing
workspace to the shell. The host supplies custom controls and its viewer
engine through `ui`. See [PDF mount and styling](pdf/README.md).

Each group exposes its page descriptor under `@jini-ai/agent-plugins/office/`
followed by `docs`, `spreadsheets`, `slides`, `pdf`, `export`, `notes` or
`stickies`. The manifest lists the views and local tools for each group. Compose
the Office SQLite adapter, the Spreadsheets analysis module and Slide Design guidance
at the host boundary when those features are enabled.

## Bind the catalog tools

Load `jini-agent-tools.json` with the lifecycle's
`defineAgentPluginToolContribution`. Before syncing the workspace projection,
bind the Office modules with `item.module.withWorkspace({ catalog })` and
retain the original loaded item metadata. The catalog implements
`list({ piece, search, trash, signal })` and returns the rows the host exposes
for that workspace. The runtime validates the tool inputs and namespaces the
local `doc_list` and `sheet_list` IDs. Omit descriptors for disabled groups
when composing the workspace projection. The browser adapter's `invoke` uses
the existing authenticated plugin tool bridge.

## Bind the sheet editing tools

`sheet_read_range`, `sheet_format` and the other `sheet_*` commands run against the host's
workbooks. Bind them like the Docs tools:

```js
import { buildSpreadsheetTools } from '@jini-ai/office/spreadsheets/tools';
import { bindSpreadsheetTools } from '@jini-ai/agent-plugins/office/tools/spreadsheet.mjs';

item.module.withWorkspace({ spreadsheets: bindSpreadsheetTools(buildSpreadsheetTools(spreadsheetHost)) });
```

Deletes declare the `destructive` effect, so the host asks before running them. A host that
already calls `registerSpreadsheetTools` has these commands under their own ids and can leave
the plugin's copies out of its workspace projection. After changing a sheet command, run
`node scripts/build-office-sheet-tools.mjs` from the repository root.

## Appearance

Load the served `ui/styles.css` asset or import
`@jini-ai/agent-plugins/office/styles.css` for the default shell chrome. The
host may override `--jini-office-*` variables on the mount or an ancestor.
Defaults fall back to Jini's shared UI tokens. Hosts can style the stable
`jini-office`, `jini-office-tabs`, `jini-office-tab` and `jini-office-page`
classes and the `data-office`, `data-piece`, `data-view` and
`data-selected` attributes directly. For a host using the shared look
controller from `@jini-ai/agent-plugins/plugin-ui`, apply the controller to
the fragment wrapper. The shell works without a stylesheet.

### Docs

Bind the docs page through the shell's existing loaders.

```js
import { createDocsPage } from '@jini-ai/agent-plugins/office/docs';

const loaders = {
  docs: async () => createDocsPage({
    docs: workspaceDocuments,
    loadEditor: () => import('@jini-ai/office/docs/tiptap'),
    delivery: fileDelivery,
    subscribe: subscribeToDocument,
    connectLive: connectLiveDocument,
  }),
};
```

The list view has a name search and All, Recent and Trash filters over `doc_list`.
New and the row actions are opt-in. A host names the tools it provides:

```js
createDocsPage({ tools: ['doc_create', 'doc_rename', 'doc_duplicate', 'doc_trash'] });
```

`doc_trash` gives both Trash and restore. A tool that is not named has no button.
Row actions also need an integer `revision` on the catalog row, and send the row's
`id`, `officeId` or `ref`, in that order, as the document id. The last-changed date comes from `updatedAt`, `updated` or
`modifiedAt`; Recent shows the 20 latest and is hidden when no row has a date.

`docs` implements the Office `DocPort`. `subscribe` publishes stored snapshots and
`connectLive` registers the active `LiveDocRequest` for the current session.
Both hooks may return teardown callbacks. `activate`, `onSelection`, `Glyph` and
`imageSource` connect the corresponding host surfaces. The loader can select
another adapter implementing the same editor mount interface. Import
`@jini-ai/office/docs/styles.css` separately to use the default styles.

Bind document tool modules using `withWorkspace({ documents })`. The workspace
binding accepts the authenticated invocation context and a dotted command ID.
The plugin projection uses its standard snake-case names. Use the stored
revision for persisted changes and the editor revision for active drafts.

`doc_read` returns formatting and pictures by block with `formatting: true`.
`doc_replace_section` and `doc_rewrite_selection` keep styles the new Markdown does
not set, report the rest in `formattingLost`, and accept `keepFormatting: false`.
`doc_replace_section` keeps tables the Markdown leaves out unless `removeTables: true`.

`createDocCommands` from `@jini-ai/office/docs` supplies read, edit, save, undo
and export over the injected document port. Use `bindDocumentTools` from
`@jini-ai/agent-plugins/office/tools/document.mjs` with those commands and a host
catalog binding. The catalog binding handles creation, navigation, rename,
duplication, restore and Library import. Bind `catalog.requestDelete` to the
host delete action for `doc.trash` with `trashed: true`. That action owns the
approval and revision check. Restore runs through the ordinary catalog binding. Artifact publication receives the
source revision precondition alongside the rendered files.

For a host command that permanently deletes saved rows, use
`bindPermanentRowDelete` from
`@jini-ai/agent-plugins/office/tools/permanent-row-delete.mjs`. Bind a
workspace-scoped `RevisionedStore` with transaction deletion and stable refs
that are never reused. Supply the registered `toolId`, a `labelRow` function,
the host's `authorize` check, and `requestApproval` connected to the visible
human confirmation card. The host authorization check throws on refusal and
runs before the card and again after the signed-in person confirms. Pass the
host-attributed approval outcome and the invocation's trusted abort signal.
The command takes `{ ref, expectedRevision }` and uses that exact revision
to delete the row and history in one storage transaction.

The optional `importInto` hook receives a Word (`.doc`, `.docx`), Markdown (`.md`)
or plain text (`.txt`) file and the target revision. `importWord` from
`@jini-ai/office/docs/docx` reads all four; text files must be UTF-8. The
optional `print` hook receives the saved HTML and page setup for host print
preview. The image source can provide a fetch implementation for inserting a
public raster image by URL.

## Spreadsheet editor

The docs and slides editor adapters include the shared Office toolbar. The spreadsheet page includes it when there is an editable grid. Import `@jini-ai/office/editor-toolbar` and its stylesheet to use the toolbar in another editor.

Use `createSpreadsheetPageAdapter` from
`@jini-ai/agent-plugins/office/spreadsheets` as the shell's `spreadsheets` loader.
The list view shares the Docs list layout and invokes the existing `sheet_list`
catalog tool for search, All, Recent and Trash. There are no workbook tools to
create, rename, duplicate, trash or restore, so those buttons come from host
functions passed as `actions`. A missing function hides its button:

```js
createSpreadsheetPageAdapter({ actions: {
  create: (title, signal) => ..., // returns the new row, or its ref
  rename: (row, title, signal) => ...,
  duplicate: (row, signal) => ...,
  trash: (row, signal) => ...,
  restore: (row, signal) => ...,
} });
```

Report a failure by returning `{ error: { code, message } }` or throwing an error
with a `code`. `trash` goes through the host's own approval if it has one; a
returned `message` is shown on the page.
Selecting a file
opens the editor view with the host-owned workbook reference.

```js
loaders: {
  spreadsheets: async () => createSpreadsheetPageAdapter({
    bindings,
    loadGrid: async () => (await import('@jini-ai/office/spreadsheets/univer')).mountSheetGrid,
  }),
}
```

Bind `open` and `patch` to the workspace editor service. Optionally supply
`download`, `pick`, `ask`, `select`, and a numeric `mountChart` slot. `mountChart`
receives `{ container, rows, style }`, where `style` is `bar`, `stacked-bar`, `line`, `area`,
`pie`, `donut` or `scatter` and each row is `{ name, value }`. A chart with several value
columns also passes `series` (their names) and gives each row `values`. Pass
`subscribe(target, changed)` to follow edits made outside the page, such as in the
assistant chat. Call `changed()` after each one; the page reopens the workbook once
its own save finishes. Return the exported file, or `{ warnings }`, from `download`
to show what the file could not keep. `subscribe` may return a teardown callback. Import
`@jini-ai/office/spreadsheets/styles.css` for the editor chrome and
`@jini-ai/office/spreadsheets/univer.css` for the default grid adapter styles.

## Slides

The Office shell loads Slides on demand through its existing page slot when the host provides `invoke`. Open an editor with `office.open('slides', 'editor', { ref })` or start its presenter or audience view with `office.open('slides', 'presenter', { ref, slideId })`. Use the host's authenticated user session so the editor receives full snapshots and native byte replies. The declared Slides stylesheet is optional.

Use `registerSlidesTools` from `@jini-ai/office/slides/tools` with the existing executor, host session policy, storage, asset resolution, and capture ports. Agent calls retain the compact result projections. The host can supply Library file picking, an annotation canvas, a fullscreen binding, and `renderStructured` from the optional React renderer. Provide `renderDeck` as `renderStructured` to retain editable shapes and text in PowerPoint. The browser mount also accepts a host export handler that returns already rendered file bytes.

Use `@jini-ai/office/slides/styles.css` in a direct React mount, or load the fragment's declared stylesheet through the plugin page loader. Override `--jini-office-slides-cover-bg`, `--jini-office-slides-cover-ink`, `--jini-office-slides-cover-accent`, and `--jini-office-slides-dialog-scrim` at the Slides root.

The Slides request and change channels default to `office:slides:request` and
`office:slides:changed`. Hosts can resolve custom transport IDs with
`resolveSlideIds({ request, changed, component })`. To override the
`OfficeSlideDeck` chat component ID, pass the same IDs to
`registerSlidesTools({ ids, ...ports })` and `createChatDeckSpec(ids)`.

The file row keeps up to 30 open files. Folders opens the available catalogs,
and Add offers any import adapters configured by the host. Supply
`importFiles` to `mountOffice`, keyed by piece. Each adapter has an `accept`
file type filter and an asynchronous `import(files, signal)` that persists the
selected files and returns their `{ref, title}` records. Imported files open
in tabs when the picker is used from Add. The Docs and Spreadsheets lists use
those same adapters and refresh their catalog after import.

To expose file tabs to the assistant, bind the workspace's `fileFrame`
alongside its catalog tools. Its `openFiles({signal})` reads tab state and its
`view({piece, ref, signal})` validates the file and opens it in the authenticated
user's workspace view. The mounted shell exposes `openFiles()` and
`view({piece, ref, title})` for that host bridge. The bridge is responsible for
binding the request to the proper view and resolving the file through its catalog.

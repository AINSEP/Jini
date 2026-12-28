# @jini-ai/canvas

The GrapesJS and source analysis adapters get `parse5` from Canvas dependencies.
Hosts still install GrapesJS explicitly.

Headless design commands and A2UI page documents with opt-in browser editing, capture and SQL storage. The root and `/views/core` load without React, DOM types, a storage driver or any editor vendor.

| Import suffix | When to use it | Host peers |
|---|---|---|
| Root | Board design commands, flow, snapshots and checkpoints | None |
| `/board` | Editable multi-screen board with injected scene and document ports | React |
| `/panels` | Element inspection, lint findings, and component, layout and guide editing | React |
| `/sql` | Durable board and checkpoint store over a host database kernel | Kysely |
| `/adapters/parse5` | Analyze HTML source and fragment context without a DOM | None |
| `/adapters/browser-capture` | Offline screen measurement, screen snapshot SVG, PNG and the incoming `page.screenshot` port | html2canvas-pro |
| `/adapters/axe` | Optional whole-document accessibility audit for offline lint | axe-core |
| `/sketch-editor` | Inject your own sketch engine | React, Jini UI |
| `/annotation-canvas` | Draw marks over host content and inject capture/submission | React, React DOM, Jini UI |
| `/html-editor` | Inject the editing engine and source-range parser | React, Jini UI |
| `/views/core` | Validate, edit, compile and rebase persisted A2UI pages and build discovery | None |
| `/views` | Render or edit a page using host ports and the shared A2UI renderer | React, host-supplied Jini UI renderer |
| `/views/style.css` | Style the page editor and component settings; the preview keeps your renderer's styles | None |
| `/settings-form` | `SchemaForm`: edit settings described by a JSON Schema, with an optional data-binding port | React |
| `/adapters/excalidraw` | Use the stock sketch editor and board scene | React, React DOM, Jini UI, Excalidraw |
| `/adapters/grapesjs` | Use the stock HTML editor and bound source helpers | React, Jini UI, GrapesJS |

## Compose the design tools

```ts
import { createCanvasHtmlPort, createDesignCanvas } from '@jini-ai/canvas';
import { createSqlCanvasStore, canvasMigrations } from '@jini-ai/canvas/sql';
import { scanHtmlRegions } from '@jini-ai/vibecoding/html/node';

await runMigrations(db, canvasMigrations, { ledgerTable: 'design_migrations' });
const store = createSqlCanvasStore({ db });
const canvas = createDesignCanvas({
  store,
  policy: hostDesignPolicy,
  html: createCanvasHtmlPort({ scan: scanHtmlRegions }),
  render: hostDesignRenderer,
  output: hostArtifacts,
});
canvas.register({ registry });
```

### Create and duplicate screens

Pass `{ designCommands: { ids: hostIds, authorize: authorizeHostCommand } }` as the second
argument to `createDesignCanvas` before registering tools. The executor uses the supplied
design tool policy for screen creation, duplication and exploration. The host supplies every new ID.

Call `design.screen.create` with the board ID and revision, title, frame and HTML. Optional CSS
and viewport width let a screen render at a different width from its board card. For
`design.screen.duplicate`, read both revisions from `design.screen.elements` and pass them as
`expectedRevision` and `screenRevision`. Copies keep their component links and independent
property values. Use `links: 'copy'` to copy outgoing hotspots or `links: 'self'` to also redirect
self-links to the copy. Create and duplicate return the new screen ID and revisions.

Use `design.screen.explore` with the same board and screen revisions plus a `count` from 1 to 6.
It returns `{ revision, screenIds }` in placement order. Each copy starts at screen revision zero.
The batch uses the same component and hotspot defaults as duplication and saves in one board
revision. If any copy fails, the board keeps its original screens.

### Remove a screen

With the same `designCommands` binding, call `design.screen.remove` through the executor
with `{ boardId, screenId, expectedRevision, screenRevision }`. Read both revisions from
`design.screen.elements`. The executor requests human confirmation for the exact screen
and revisions. An intervening board edit requires a fresh read and confirmation.

Success returns `{ revision, screenId }`. The screen moves to Trash, its incoming and outgoing
hotspots and component bindings are removed, and the flow start is cleared if it pointed to
that screen. Finish the turn to close its checkpoint. Restoring that checkpoint requires a
separate confirmation and recovers the card, links, bindings and flow start.

### Inspect a screen element

Call `design.screen.inspect` with `{ boardId, screenId, handle }` through the host's executor.
The response includes the board revision, ordered inline declarations, exact CSS variable
references, probable literal token matches and any component instance with its explicit props.
`ancestors` lists handled ancestors outermost first. Bind source analysis for parser ancestry and
decoded attributes. Scan-only hosts report proven enclosing ranges with `ancestryComplete: false`.
Hosts without a measurement binding get authored data with `measurementCoverage: 'unbound'`.
To add computed data, bind `measure: createBrowserMeasure({ document, resolveDocument })`
in the host's `createDesignCanvas` dependencies. Import the factory from
`@jini-ai/canvas/adapters/browser-capture`. The resolver receives the pinned board, principal and
screen ID. Return authorized script-free HTML with that screen's CSS and board tokens composed in,
the screen viewport, `{ boardId, principalId, screenId, revision }` and an `assertCurrent` callback
that checks the same identity and revision. Embed any required images and fonts as data URLs.

A computed result has `measurementCoverage: 'computed'` and a `computed` row with a document-space
CSS-pixel box and bounded computed styles. The adapter measures below the fold in one offline frame,
waits for fonts, and rejects stale results and timeouts.

In a React host, import `InspectPanel` from `@jini-ai/canvas/panels`. Pass the current
`selection` as `{ boardId, screenId, handle, revision }` or `null`, localized `labels`, and a
stable `inspect(input, { signal })` callback that forwards to the authorized
`design.screen.inspect` executor. Update the selection revision when the board advances.
The panel cancels replaced reads and discards late replies, preserves authored CSS when
measurement is unavailable, and accepts an optional `formatColour(value, property)` for
computed foreground and background colours.

### Edit element layout in React

Import `ComponentPanel` from `@jini-ai/canvas/panels` and pass the current board,
the selected screen ID and handle, and host labels. Forward its typed `execute`
callback through your authorized executor and publish the saved snapshot in
`onSaved`. Supply the same HTML port used by the executor to offer eligible
swap targets. The panel displays inherited and explicit properties, applies
exact variant rows, resets one property at a time, and detaches while preserving
the rendered element.

Import `LayoutPanel` from `@jini-ai/canvas/panels` and supply the current
`{ boardId, screenId, handle, revision }`, localized labels, and stable callbacks
for the authorized `design.screen.layout` and `design.screen.setLayout` tools.
Use `onSaved({ revision })` to refresh the host's board selection so the panel reads
the confirmed layout and measured box. A failed write keeps the form draft.

### Lint a screen or board

Call `design.screen.lint` with `{ boardId, screenId? }` through the host's executor.
Source analysis adds checks for unhandled markup. Scan-only hosts report handled
coverage. The result includes the board revision, findings, per-screen coverage
and a truncation flag. This read checks authored markup, token literals and hotspot
references. To add computed contrast, bind the optional lint port:

```ts
import { createBrowserLint } from '@jini-ai/canvas/adapters/browser-capture';

const lint = createBrowserLint({ document, resolveDocument });
// Pass lint to createDesignCanvas with the existing store, policy and HTML port.
```

Reuse the authorized document resolver from `createBrowserMeasure`. Contrast checks
visible direct text at unique handles and reports unknown backdrops separately.
Inspect `coverage` to see whether contrast ran for each screen.

Add the optional accessibility audit to the same offline pass:

```ts
import { createAxeAudit } from '@jini-ai/canvas/adapters/axe';
const lint = createBrowserLint({ document, resolveDocument }, { audit: createAxeAudit() });
```

The installed optional `axe-core@4.14.1` engine initializes in the host realm with the offline
window as its DOM context. The host script policy must allow that initialization. Scripts remain
disabled in the offline frame. The command reports one finding per failing node. A unique published
handle addresses the finding when available. `coverage.audit` records whether the audit ran.

Import `LintPanel` from `@jini-ai/canvas/panels` to show findings by screen with
coverage and truncation notices. Pass the current `scope` as
`{ boardId, screenId?, revision }` or `null`, localized `labels` and `screenLabel`,
and a stable `lint` callback that forwards to the authorized executor. Supply
`canJump` to verify a unique selectable handle at that revision and `onJump` to
select it. Update the scope revision whenever the board advances.

### Edit screen layout

Call `design.screen.layout` with `{ boardId, screenId }` to read authored inline layout at
the current board revision. Include `handle` to limit the read to one element. Pass that
revision as `expectedRevision` when calling `design.screen.setLayout`.

A layout edit can set a stack, grid or block container, change child sizing, or do both.
For example, send `container: { mode: 'grid', columns: 3, gap: 15 }` for three equal
columns with 15 CSS pixels between them. Send `child: { sizing: 'hug' }` to fit one child to
its content while keeping its display unchanged. The browser applies the resulting CSS.

Use `design.screen.setConstraints` with the same revision and handle to pin an element inside
its CSS containing block. Set the intended parent to `position: 'relative'` first if it
needs to establish that block. For example, send `position: 'absolute'`,
`horizontal: { pin: 'scale', start: 10, end: 20 }` and `vertical: { pin: 'center' }`.
The horizontal edges then follow the parent width while the element stays vertically centered.
Use `position: 'static'` or `'relative'` to clear pins and their generated translation.
Layout reads return recognized anchors and optional measured boxes when the host binds `measure`.

### Opt into HTML source analysis

HTML component writes require an analyzer. Add it to the existing host binding as shown below.
A scan-only binding rejects HTML component writes with `canvas.port.missing`.

```ts
import { createCanvasHtmlPort } from '@jini-ai/canvas';
import { createSourceAnalysis } from '@jini-ai/canvas/adapters/parse5';
import { scanHtmlRegions } from '@jini-ai/vibecoding/html/node';

const html = createCanvasHtmlPort({ scan: scanHtmlRegions, analyze: createSourceAnalysis() });
// Pass html to createDesignCanvas with the existing store and policy.
```

The analyzer describes the parsed fragment, including unhandled elements, decoded values and original
offsets. The scan remains authoritative for handled edits. When both are bound, the analyzer
must confirm an inner range before Canvas exposes it for an edit. Raw text and recovered
boundaries may still appear in inspection. Scan-only hosts can keep their current binding for text
tools, reads and snapshots.

Declare `properties: { icon: 'swap' }` with an HTML slot such as
`<span data-prop="icon">Default icon</span>`. Bind or call `design.component.setProps`
with `props: { icon: 'checkmark' }` to insert the base defaults of the board-local
`checkmark` component. The target must be a different definition without swap slots
or element handles. Target updates refresh every referencing instance in the same
revision. Reset the slot to restore its authored markup.

Use `design.component.resetProps` with `names: ['title']` to restore the authored default for one slot.
Binding and definition edits preserve handle references and fail atomically when a changed screen
would exceed 256 KiB or the operation would exceed 2 MiB of UTF-8 HTML. Pass text overrides for
text definitions. Use `setProps` for HTML slots, or detach first to edit saved content directly.

For alternate HTML on a linked instance, add rows with `design.component.addVariant`.
For example, use `key: { size: 'compact', tone: 'quiet' }` and HTML with the same declared slots
as the base. Select that exact key with `design.component.setVariant`, or pass `key: null` to
restore the base. The instance stays linked and keeps its explicit property values. Use
`design.component.list` to read the matrix and current selections.

Invoke tools only through your existing `ToolExecutor`. Use the same authorized write path for
the board UI and agents. The executor's `ExecutionDelegate.onConfirm` receives the exact restore
target. Call `finishTurn` once all executions in a board turn have settled, including when the
turn failed or was cancelled. The store writes each checkpoint with the same transaction as the
board revision. A restore writes the selected checkpoint's before state as a new revision.

Design command errors can include a `Details: canvas.<code>` suffix. For example,
`canvas.revision.stale` means to reload the board before editing, while `canvas.screen.missing`
means the requested screen is absent. Hosts that compare the full error text can migrate to the
suffix, for example `result.error?.endsWith('Details: canvas.revision.stale')`. Handle cancelled
executions through the executor's `cancelled` status.

Use `BoardCanvas` with `excalidrawBoardScene` for the stock editable board. On the server,
`createSqlBoardStore` combines SQL reads and thumbnail writes with your notification transport and
owner-bound layout tool execution. Give the board your
snapshot subscription, human-authorized layout saves, offline screen and asset rendering, selection
and placement callbacks. Bind `createExcalidrawBoardScene({ files })` if the toolbar's native image
files must survive reloads. The host stages those bytes before accepting a layout with image IDs.
Keep visual card IDs and prototype hotspots separate. Use the
[Event schedule](examples/event-schedule.json) or [Resource checkout](examples/resource-checkout.json)
fixture to bootstrap a board with `store.insertBoard({ board })`.

Use `design.flow.link` to add click, hover or timed links by stable hotspot ID. For a timed
overlay, send `action: 'overlay'`, the destination as `targetId`, and
`trigger: 'after-delay', delayMs: 500` with the usual board revision and source handle.
A replacement uses the same `hotspotId`. Omitted trigger and transition mean click and instant.
Old snapshots keep those fields absent on reads. `stepFlow` applies a selected hotspot and can
run in a headless host. The host schedules triggers and renders transitions.

A host with a separate store can import `arrangeBoard` and `saveBoardLayout` from the headless
entry or `/board`. These pure helpers validate and project changes. The host still authorizes
the caller and atomically checks and increments the revision. The board entry also exports
`layoutEdit` and `rebaseLayout`. A pending move can follow a revision that changes another card.
An overlapping move or concurrent drawing replacement requires conflict handling. Use
`renderLayoutConflict` for a custom notice. Call `discardConflict()` only when the user elects
to discard the local draft. A host handling `onSaveFailure` can offer the same action via `layoutRef`.

Hosts with custom scene drivers can opt into snap math by installing `@grida/cmath@0.2.4` and importing
`createGridaSnap` from `@jini-ai/canvas/adapters/grida-snap`. Call `snapAxis` from
`@jini-ai/canvas/board` with the port, one axis, board-unit anchors and the current zoom.
The helper uses a five-screen-pixel radius and returns a board-unit correction and paired anchor indices.
The port also measures signed offsets and straight-line distances in board units.

To enable live smart guides with a custom driver, declare `supportsDragAdjustment: true` on
`BoardScenePort` and pass the math provider as `BoardCanvas.snap`. Call the supplied `adjustCardDrag`
with the proposed geometry of the entire selected group and apply its returned board-unit offset
once to every card. Pass `null` when the drag ends or is canceled.

The Excalidraw adapter supports native snapping through
`createExcalidrawBoardScene({ initialAppState: { objectsSnapModeEnabled: true } })`.
The board displays adjacent distances from the native drag. The engine manages snapping and undo.

For a narrow editor, pass `createExcalidrawBoardScene({ UIOptions: { tools: { image: false } },
minFitZoom: 0.5, overlayCards: true })`. Overlay cards use draggable rectangles without link badges.
Saved vector items render as SVG cards in both board modes without a `renderImage` callback.
Resizing a vector card changes its frame and preserves its path, fill rule and paint.
Custom scene drivers should carry vector fields forward when reporting new geometry. For example,
pass `{ ...projectedVector, width: nextWidth }` to `renderItem` and in the updated scene.
The factory accepts `initialAppState` and `detectScroll`. Set `autoFit={false}` to keep a supplied
viewport. The board refreshes on ancestor scroll and pointer entry. Use `fixedScreenSize` to keep
host dimensions and `interactiveCards` to give custom cards pointer events. Leave the card body
pointer-transparent and enable events on individual controls to retain canvas dragging.
The layout ref exposes `fit()`, `refresh()`, `zoom('in')`, `zoom('out')`, and `zoom({ to: 0.75 })`
alongside `flushLayout()`. Custom scene drivers may omit zoom and refresh support.

For export, resolve only documents authorized at the requested board revision. The host can bind
its existing desktop `RenderService.renderToPdf` and PNG capture, including a composed board.
Hosts can also bind `CanvasRenderPort.renderSvg` alongside `CanvasOutputPort` to enable
`design.export.svg`. Pass the board ID, screen ID and exact board revision. The command
returns an opaque **Screen snapshot SVG** reference. The renderer supplies offline SVG bytes
and the host serves the result as a download. **Drawing SVG** is a separate sketch export.
In a browser host, bind the adapter alongside the existing PNG/PDF method:

```ts
import { createBrowserSvg } from '@jini-ai/canvas/adapters/browser-capture';

const render = { render: renderPngOrPdf, renderSvg: createBrowserSvg({ document, resolveDocument }) };
// Pass render and the existing artifact output port to createDesignCanvas.
```

Use the same pinned resolver contract as `createBrowserMeasure`. The **Screen snapshot SVG**
uses a viewport-sized XHTML `foreignObject` for text, basic layout, solid paint and bounded
embedded PNG/JPEG images. It is intended for browsers that render XHTML inside SVG. Screens with
unsupported content, effects or clipping return a coded diagnostic recommending PNG.

Use `createBrowserCapture` for full-page markup and its revision geometry. CSS coordinates are
relative to the upper-left document origin, with `scale` converting them to raster pixels.
To enable the existing agentic page tool, pass
`{ captureScreenshot: createBrowserCaptureScreenshot({ document, resolveDocument }) }`
when composing its page port. The adapter rejects stale or cancelled captures and blocks network resources.

## Vector snapshot contract

The optional `@jini-ai/canvas/adapters/paper` entry supplies headless path operations on Node
22.22.0 or later with `paper@1.0.0-rc.2`. Bind it as `pathOps` for vector commands.

```ts
import { createPaperPathOps } from '@jini-ai/canvas/adapters/paper';
const pathOps = createPaperPathOps({ timeoutMs: 2_000 });
const { path, bounds } = await pathOps.normalize({
  d: 'M 10 10 L 30 10 L 30 30 L 10 30 Z',
  fillRule: 'nonzero',
});
```

Each operation runs in a disposable worker and returns a path local to its geometric bounds.

Boards can persist `CanvasVectorItem` records in `items`. Each vector carries a closed,
absolute M/L/C/Z path, a fill rule, local view dimensions, and solid fill and stroke paints.
Paths can contain multiple closed contours, including holes. Vectors have a separate 250-item
budget from sketch marks and retain their item IDs in checkpoints.

When reading heterogeneous `items`, narrow by `item.kind === 'vector'` before using `item.path`.
Existing snapshot records load without migration. `CanvasPathOpsPort` defines an optional headless
geometry binding. The board contract ships ahead of the geometry adapter, card renderer and tools.

## Browser regressions

From a Jini checkout after building Canvas, run
`CANVAS_CHROMIUM_BIN=chromium node --test scripts/browser-tests/canvas.test.mjs`.
Set `CANVAS_TEST_ELECTRON=1` to include the native PDF and renderer capture checks. The harness uses
the reference desktop Electron install, or a binary supplied in `CANVAS_ELECTRON_BIN`.

## Browser editors

Install `@jini-ai/ui` before importing `@jini-ai/canvas/sketch-editor` or
`@jini-ai/canvas/html-editor`. The editors use shared theme and UI helpers.
The Canvas root and `@jini-ai/canvas/views/core` do not load UI.

For `@jini-ai/canvas/adapters/excalidraw`, install `@jini-ai/ui`, the Excalidraw engine, and the React 18 peers:

```sh
npm install @jini-ai/canvas @jini-ai/ui @excalidraw/excalidraw@0.18.1 react@^18.3.1 react-dom@^18.3.1
```

Excalidraw 0.18.1 declares React 19 support, but pins Radix Tabs 1.0.2, whose peer range
stops at React 18. To use the stock adapter in a React 19 host, add this override to the
host's root `package.json` (npm syntax) and regenerate the host lockfile.

```json
{
  "overrides": {
    "@excalidraw/excalidraw@0.18.1": {
      "@radix-ui/react-tabs": "1.1.13"
    }
  }
}
```

For pnpm, use the equivalent selector
`@excalidraw/excalidraw@0.18.1>@radix-ui/react-tabs` in the host's overrides. This limit is
specific to the stock adapter. React 19 hosts can also use `@jini-ai/canvas/sketch-editor`
with an injected compatible engine.

Hosts opt in to the stock adapter by installing Excalidraw. Excalidraw 0.18.1
pins Nano ID 3.3.3, and its Mermaid adapter pins Nano ID 4.0.2. Mermaid's
parser tree also has exact Lodash ES 4.17.21 pins through Chevrotain. An
unoverridden host can still resolve those affected versions even though
Jini's workspace lockfile resolves patched versions. Installing a newer
Mermaid alongside Excalidraw leaves the adapter's own Mermaid dependency in
place. Package managers apply overrides from the host root. Hosts with their
own sketch engine can omit Excalidraw.

Until Excalidraw ships a fixed dependency tree, merge these npm overrides into
the host's root `package.json` and reinstall to update the lockfile. Keep the Radix Tabs override too if you use React 19.

```json
{
  "overrides": {
    "@excalidraw/excalidraw": { "nanoid": "3.3.19" },
    "@excalidraw/mermaid-to-excalidraw": { "nanoid": "5.1.16" },
    "chevrotain": { "lodash-es": "4.18.1" },
    "@chevrotain/cst-dts-gen": { "lodash-es": "4.18.1" },
    "@chevrotain/gast": { "lodash-es": "4.18.1" },
    "chevrotain-allstar": { "lodash-es": "4.18.1" },
    "dagre-d3-es": { "lodash-es": "4.18.1" }
  }
}
```

For pnpm, merge the equivalent overrides into the host's root
`pnpm-workspace.yaml` and run `pnpm install`.

```yaml
overrides:
  '@excalidraw/excalidraw>nanoid': 3.3.19
  '@excalidraw/mermaid-to-excalidraw>nanoid': 5.1.16
  'chevrotain>lodash-es': 4.18.1
  '@chevrotain/cst-dts-gen>lodash-es': 4.18.1
  '@chevrotain/gast>lodash-es': 4.18.1
  'chevrotain-allstar>lodash-es': 4.18.1
  'dagre-d3-es>lodash-es': 4.18.1
```

Run your package manager's production audit after regenerating the lockfile.

The adapter imports Excalidraw's public stylesheet
`@excalidraw/excalidraw/index.css`. Your browser bundler resolves it using Excalidraw's
`production` or `development` export condition. Excalidraw uses browser globals during
initialization, so the packed-install guard bundles this entry rather than running it in Node.

To enable **Export drawing SVG**, add the optional host save callback. The bundled adapter
renders the same live drawing and files used for PNG export. A custom engine can opt in
with `exportToSvg` on `SketchEditorEnginePort`. Existing hosts can keep their PNG callback.

```tsx
import { SketchEditor } from '@jini-ai/canvas/adapters/excalidraw';

<SketchEditor {...editorProps} onExportSvg={async ({ bytes, mime }) => {
  await saveDownload('diagram.svg', bytes, mime);
}} />;
```

Drawing SVG contains editable sketch shapes and text. The file uses viewer fonts and
supports local drawing references and embedded raster images. Active markup and external
references fail before the save callback. Label browser-viewable HTML exports
**Screen snapshot SVG** and use **Drawing SVG** for sketch exports.

For `@jini-ai/canvas/adapters/grapesjs`, install `grapesjs`, `@jini-ai/ui`, and `react`.
Let the browser bundler resolve vendor assets and keep any host asset-path configuration.
The editor entries do not load the vendor runtimes. The legacy engine model type names
are still available for adapters typed against those peers.

```tsx
import { InteractiveHtmlEditor } from '@jini-ai/canvas/adapters/grapesjs';

<InteractiveHtmlEditor html="<p>Hello</p>" onChange={saveDraft} />;
```

For artifact markup, keep `ArtifactView` in `@jini-ai/ui/renderers` and wrap its output in the
host's annotation overlay. Install `react`, `react-dom`, and `@jini-ai/ui` in your app before importing
`@jini-ai/canvas/annotation-canvas`. The annotation overlay uses the React DOM portal API.

```tsx
import { AnnotationCanvas } from '@jini-ai/canvas/annotation-canvas';
import { ArtifactView } from '@jini-ai/ui/renderers';

<ArtifactView file={file} registry={registry} slots={{
  wrapContent: content => <AnnotationCanvas active port={capturePort}>{content}</AnnotationCanvas>,
}} />;
```

## A2UI pages

Save a versioned JSON document and a separate host revision. The document stores stable component
IDs, ordered child references, a catalog ID, a title and an optional data model. It does not store
rendering callbacks, connector queries or A2UI message history.

```tsx
import { CanvasEditor, ViewCanvas, type CanvasEditorPorts } from '@jini-ai/canvas/views';
import { createCanvasCatalog } from '@jini-ai/canvas/views/core';
import { A2uiSurfaceRenderer, buildA2uiCatalogFromRegistry } from '@jini-ai/ui/a2ui';

const { catalog, query } = createCanvasCatalog({
  catalogId: 'host.pages', manifests: registry.list(), buildCatalog: buildA2uiCatalogFromRegistry,
});
const ports: CanvasEditorPorts = {
  catalog, clock, ids, palette, newNodeId, store, dispatchAction,
  render: props => <A2uiSurfaceRenderer {...props} registry={registry} />,
};

<CanvasEditor pageId={pageId} ports={ports} />;
<ViewCanvas pageId={pageId} document={document} ports={ports} />;
```

The identifiers in the example other than the imported APIs, `catalog`, `query` and `ports` are supplied by the host. Inject `query` into the daemon's component-catalog port to make existing HTTP/MCP discovery use the same runtime schemas. A headless daemon can import the builder from `@jini-ai/ui/interactive-ui/manifests` without loading the renderer. Inject a renderer adapter and an explicit child slot codec for any custom container. The host resolves live data, authorizes opaque action IDs and atomically compares the expected storage revision. Preview uses fixture data with interactions disabled.

[API and composition details](docs/spec/api.spec.md)

Historically the UI root documented this boundary as follows. The isolation remains, but the editor
paths are no longer UI exports.

> Heavy editors use dedicated @jini-ai/ui/sketch-editor and
> @jini-ai/ui/html-editor entries so ordinary root imports do not
> load their editor dependencies. See packages/ui/README.md for package scope.

## Screen alignment metadata

Use the authorized `design.screen.setGrid` and `design.screen.setGuides` tools to save
screen-specific alignment settings in document CSS pixels. Each tool takes the current
board revision and replaces its list. Send an empty list to clear it. Older snapshots can
omit either field. Alignment edits participate in checkpoint history and preserve the
render inputs used for stored thumbnails.

The built-in `BoardCanvas` cards draw saved grids and guides at document scale. Set
`showRulers` to display rulers independently of that metadata. Custom cards can render
`GuidesOverlay` in their own document-coordinate layer. In `@jini-ai/canvas/panels`,
`GuidesPanel` takes the selected screen, its current board revision, host labels and a
`setGuides` callback. Route that callback through the authorized `design.screen.setGuides`
command and publish the resulting snapshot. Keep ruler visibility in host UI state.

### Play a prototype

Import `PrototypePlayer` from `@jini-ai/canvas/prototype` in React hosts. Pass the
authorized board snapshot, a `documents.resolveDocument` binding, a host
measurement callback and `onError`. Measure the supplied resolved body at the
supplied viewport and return one box per handle in unscaled document CSS pixels.
Honor the abort signal. The player renders hit buttons over sandboxed previews and
uses the board start screen, click, hover, timed links and overlay-first Back.
Playback state lives in the player and resets when the board revision changes.

The player uses the browser View Transitions API for dissolve, slide, push and
smart. Smart animates up to eight shared regions between screens using exact
handle matches. Ambiguous or unavailable regions use dissolve. Playback
advances immediately when the API is
unavailable or the user prefers reduced motion. To provide a host animation,
pass a `CanvasTransitionPort` as the optional `transition` prop.

### Offline Excalidraw fonts

Run `copyExcalidrawFonts({ publicDir })` from
`@jini-ai/canvas/adapters/excalidraw/fonts` before serving or packaging the
app. The helper copies the installed Excalidraw font tree to
`publicDir/excalidraw/fonts`. The adapter defaults to `/excalidraw/` for
web hosts and `./excalidraw/` beside the document for packaged file URLs. For a custom location, pass
`assetDirectory` to the helper and set `window.EXCALIDRAW_ASSET_PATH` before
mounting the canvas. The adapter removes the upstream esm.sh FontFace
fallback so a local `font-src` policy can serve the fonts offline.

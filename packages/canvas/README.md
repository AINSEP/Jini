# @jini-ai/canvas

Headless design commands and opt-in browser editing surfaces. The root loads without React,
DOM types, a storage driver or any editor vendor. Custom page views are not part of this release.

| Import suffix | When to use it | Host peers |
|---|---|---|
| Root | Board design commands, flow, snapshots and checkpoints | None |
| `/board` | Editable multi-screen board with injected scene and document ports | React |
| `/sql` | Durable board and checkpoint store over a host database kernel | Kysely |
| `/adapters/browser-capture` | Offline PNG and the incoming `page.screenshot` port | html2canvas-pro |
| `/sketch-editor` | Inject your own sketch engine | React, Jini UI |
| `/annotation-canvas` | Draw marks over host content and inject capture/submission | React, Jini UI |
| `/html-editor` | Inject the editing engine and source-range parser | React, Jini UI |
| `/adapters/excalidraw` | Use the stock sketch editor and board scene | React, React DOM, Jini UI, Excalidraw |
| `/adapters/grapesjs` | Use the stock HTML editor and bound source helpers | React, Jini UI, GrapesJS, parse5 |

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

Invoke tools only through your existing `ToolExecutor`. Use the same authorized write path for
the board UI and agents. The executor's `ExecutionDelegate.onConfirm` receives the exact restore
target. Call `finishTurn` once all executions in a board turn have settled, including when the
turn failed or was cancelled. The store writes each checkpoint with the same transaction as the
board revision. A restore writes the selected checkpoint's before state as a new revision.

Use `BoardCanvas` with `excalidrawBoardScene` for the stock editable board. On the server,
`createSqlBoardStore` combines SQL reads and thumbnail writes with your notification transport and
owner-bound layout tool execution. Give the board your
snapshot subscription, human-authorized layout saves, offline screen and asset rendering, selection
and placement callbacks. Bind `createExcalidrawBoardScene({ files })` if the toolbar's native image
files must survive reloads. The host stages those bytes before accepting a layout with image IDs.
Keep visual card IDs and prototype hotspots separate. Use the
[Event schedule](examples/event-schedule.json) or [Resource checkout](examples/resource-checkout.json)
fixture to bootstrap a board with `store.insertBoard({ board })`.

For export, resolve only documents authorized at the requested board revision. The host can bind
its existing desktop `RenderService.renderToPdf` and PNG capture, including a composed board.
Use `createBrowserCapture` for full-page markup and its revision geometry. CSS coordinates are
relative to the upper-left document origin, with `scale` converting them to raster pixels.
To enable the existing agentic page tool, pass
`{ captureScreenshot: createBrowserCaptureScreenshot({ document, resolveDocument }) }`
when composing its page port. The adapter rejects stale or cancelled captures and blocks network resources.

## Browser regressions

From a Jini checkout after building Canvas, run
`CANVAS_CHROMIUM_BIN=chromium node --test scripts/browser-tests/canvas.test.mjs`.
Set `CANVAS_TEST_ELECTRON=1` to include the native PDF and renderer capture checks. The harness uses
the reference desktop Electron install, or a binary supplied in `CANVAS_ELECTRON_BIN`.

## Browser editors

The stock adapters import their peers' CSS. Let the browser bundler resolve vendor assets and keep
any host asset-path configuration. The editor entries do not load the vendor runtimes. The legacy
engine model type names are still available for adapters typed against those peers.

```tsx
import { InteractiveHtmlEditor } from '@jini-ai/canvas/adapters/grapesjs';

<InteractiveHtmlEditor html="<p>Hello</p>" onChange={saveDraft} />;
```

For artifact markup, keep `ArtifactView` in `@jini-ai/ui/renderers` and wrap its output in the
host's annotation overlay.

```tsx
import { AnnotationCanvas } from '@jini-ai/canvas/annotation-canvas';
import { ArtifactView } from '@jini-ai/ui/renderers';

<ArtifactView file={file} registry={registry} slots={{
  wrapContent: content => <AnnotationCanvas active port={capturePort}>{content}</AnnotationCanvas>,
}} />;
```

[API and composition details](docs/spec/api.spec.md)

Historically the UI root documented this boundary as follows. The isolation remains, but the editor
paths are no longer UI exports.

> Heavy editors use dedicated @jini-ai/ui/sketch-editor and
> @jini-ai/ui/html-editor entries so ordinary root imports do not
> load their editor dependencies. See packages/ui/README.md for package scope.

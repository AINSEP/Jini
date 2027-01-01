# Canvas API

The root exposes design commands and compiles without DOM types. It loads without React, drivers or editor vendors.

| Entry | Public contract |
|---|---|
| Root | `createDesignCanvas`, `designCommandSchemas`, `stepFlow`, snapshot and checkpoint contracts, storage/source/render/artifact ports |
| `/board` | `BoardCanvas`, `ScreenFrame`, scene projection/reconciliation, scene and document ports |
| `/panels` | `ComponentPanel`, `InspectPanel`, `GuidesPanel`, `LayoutPanel`, `LintPanel` and their props |
| `/sql` | `createSqlCanvasStore`, `createSqlBoardStore`, `canvasMigrations` over an injected SQLite or PostgreSQL kernel |
| `/adapters/browser-capture` | `createBrowserMeasure` for offline geometry, `createBrowserLint` for contrast, `createBrowserSvg` for screen snapshot SVG, and `createBrowserCapture` and `createBrowserCaptureScreenshot` for isolated PNG capture |
| `/adapters/axe` | `createAxeAudit` binds the optional axe-core browser engine |
| `/adapters/paper` | `createPaperPathOps` supplies optional headless path geometry on Node |
| `/sketch-editor` | `SketchEditor` with explicit `dependencies.engine`, scene contracts and save/export hooks |
| `/annotation-canvas` | `AnnotationCanvas`, mark/drawing contracts and host capture/submission port |
| `/html-editor` | `InteractiveHtmlEditor` with explicit `dependencies`, the HTML lifecycle hook, parser-indexed source helpers and integrity errors |
| `/views/core` | `CanvasDocument`, `createCanvasCatalog`, `validateCanvas`, `compileCanvas`, `editCanvas`, `rebaseCanvas`, `normalizeCanvasRoot` |
| `/views` | `ViewCanvas`, `CanvasEditor`, and renderer, editor, palette, settings, action and revision ports |
| `/adapters/excalidraw` | Stock engine, `SketchEditor` with its default engine and an optional override, and `useWiredSketchSaveWorkflow` |
| `/adapters/grapesjs` | Stock engine and range parser, bound editor and source utilities and an object-form stock editor hook |

## Canvas editor composition

`SketchEditorEnginePort` binds sketch rendering and image export. `HtmlEditorEnginePort` mounts prepared
inert source and `HtmlEditorSourceRangePort` supplies authored source offsets. `AnnotationCanvasPort`
keeps preview capture host-owned. Use the stock editor adapters at the host composition root, or pass
your own ports. The Canvas root does not load any editor peers.

## Design Canvas host composition

| Port | Host responsibility |
|---|---|
| `CanvasStore` | Immutable asynchronous snapshots, compare-and-swap writes, and atomic before/after checkpoint records. |
| `CanvasHtmlPort` | Host-supplied handled scan ranges and optional `analyze({ html, contextTag? })` for parsed fragment inspection. Bind with `createCanvasHtmlPort({ scan, analyze })`. |
| `/adapters/parse5` | Universal `createSourceAnalysis()` factory. The fragment context defaults to HTML `div`. |
| `CanvasRenderPort` | Resolve a pinned screen or host-composed board to PNG or PDF without accepting a caller URL. Optional `renderSvg` receives the pinned board, principal, screen ID and signal for a screen snapshot SVG. |
| `CanvasPathOpsPort` | Optional path normalization and boolean geometry contract. Returns a local path and its bounds before rebasing. Combine takes ordered operands in scaled board-space frames. |
| `CanvasOutputPort` | Store authorized bytes by board and revision, returning only an opaque reference. |
| `BoardStorePort` | Snapshot subscription, authorized revision-fenced layout and thumbnail persistence. |
| `BoardScenePort`, `BoardDocumentPort` | Editor surface, non-undoable reconciliation and isolated host-owned screen/asset rendering. |
| `CapturePageScreenshot` | Resolve an authorized offline page and verify its revision before returning bounded PNG bytes. |

### Vector records

`createPaperPathOps({ timeoutMs? })` implements `CanvasPathOpsPort` using `paper@1.0.0-rc.2`.
It normalizes closed absolute M/L/C/Z paths and supports union, subtraction, intersection and XOR.
Combine applies each operand's board frame on both axes. The result contains geometric bounds
and a rebased compound path. Each operation accepts an abort signal and terminates its worker
before settling. The default deadline is 2,000 ms. Empty results have code `canvas.vector.empty`,
and operations that exceed the deadline have code `canvas.vector.timeout`.

`CanvasBoardItem` discriminates `kind: 'vector'` from existing items. A vector requires
`path: { d, fillRule, viewWidth, viewHeight }`, `fill`, and `stroke`. Paint is six-digit hex
or `none`. The path uses explicit absolute M/L/C/Z commands with finite coordinates and every
contour closes with Z. The bounds are 16,000 characters and 512 segments, including closing segments.
The fill rule is `nonzero` or `evenodd`. The canonical port result uses a zero local origin.
Each board can hold 250 vectors independently of its 250 sketch marks. Vector IDs share the
board's item, drawing, screen and Trash namespaces. Vector records use existing snapshot and
checkpoint JSON storage.

`projectBoard` emits `BoardSceneElement` rows with `kind: 'vector'` and the stored
`path`, `fill` and `stroke`. Their width and height include the saved card scale.
`BoardCanvas` maps the path view box independently to each frame dimension and applies
the stored fill rule and a one-local-unit stroke. Layout saves update the frame while
preserving the vector data.

## Design commands

| IDs under `design.` | Rules |
|---|---|
| `checkpoint.list/diff/restore` | Report status/revisions and stable-ID additions, removals, and changes. Restore is a new compare-and-swap write after the executor's scoped, time-limited human confirmation. |
| `flow.link/unlink/setStart/read` | An identified hotspot points to a handled source element. Navigate, back and one overlay are pure state transitions. |
| `screen.create/duplicate` | Available with the host `designCommands` ID allocator and executor authorization. Each command creates one screen in one revision-fenced board write. |
| `screen.explore` | Same host binding and authorization as duplicate. Takes `boardId`, `expectedRevision`, `screenId`, `screenRevision`, integer `count` (1–6) and optional `links` (none, copy or self). Returns `{ revision, screenIds }` in placement order after one commit. Copies start at screen revision zero. Capacity, placement or ID errors leave the board unchanged. |
| `screen.inspect` | Read authored inline CSS and linked instance values by handle at the returned board revision. |
| `screen.remove` | Available with the host `designCommands` ID binding. Takes `{ boardId, screenId, expectedRevision, screenRevision }` and returns `{ revision, screenId }`. The executor requires single-use confirmation of the frozen input and principal. Removal is one revision-fenced write to Trash that clears the screen's links, bindings and flow start. Checkpoint restore requires separate approval. |
| `screen.layout` | Read authored inline layout of all handled elements or one specified handle. |
| `screen.setConstraints` | Set or clear CSS pins on a handled element in one revision-checked write. |
| `screen.setLayout` | Set a handled element’s container layout, child sizing, or both in one revision-checked write. |
| `screen.elements/patchElement/setViewport` | Source ranges come from the injected parser. Duplicate handles are rejected. Text is escaped and must be on a leaf. Layout edits use allowlisted keys and values. |
| `screen.setGrid/setGuides` | Revision-fenced replacement of optional screen alignment metadata. An empty array clears the corresponding list. |
| `component.create/update/bind/detach/list` | Board-local linked text definitions. Text instances may override their text. Detach preserves the current saved HTML. |
| `component.setProps` | Components may also define HTML with typed `data-prop` slots. Each call updates only the supplied instance values. Text is escaped and boolean values toggle `hidden` (true shows). Swap values are board-local component IDs. The selected variant supplies the slot and the target supplies its base defaults. Targets must be different definitions without handles or swaps. Target edits refresh all referencing screens atomically. Definition updates must accept all stored values. Replacing inner HTML must preserve handles referenced by instances and hotspots and cannot introduce duplicate handles. |
| `component.resetProps` | Supply `screenId`, `handle` and 1–64 unique property `names` with the board revision. Clear only those overrides and render the corresponding defaults. |
| `component.addVariant/removeVariant` | Supply a `componentId` and exact `key` with the board revision. Adding also requires `html` (up to 16,000 characters). An HTML definition can contain up to 32 rows. Each key maps 1–4 axes to choices. The keys are order-independent and all rows share the same axes and declared slots. Duplicate rows and removal of selected rows are rejected. |
| `component.setVariant` | Supply a `screenId`, `handle` and exact `key` with the board revision. Use `null` for the base. The selected HTML is resolved before applying overrides. Variant writes are available with the HTML analyzer. List returns optional `variants` and `variant` fields. Checkpoint diff uses existing component and instance identities. |
| `token.list/set` | Typed board-local CSS variables. The host injects them into screen and board rendering. |
| `board.arrange/saveLayout` | Arrange stable IDs using board-space coordinates, scale, or explicit base dimensions. The UI uses the same revision fence and injects its drawing save port. Host policy must restrict direct layout saves to human editor sessions. |
| `export.png/pdf`, `markup.capture` | Pin by board, principal and expected revision. Return opaque references only. Markup geometry is CSS pixels from the origin, with scale and an explicit truncation flag. |
| `export.svg` | Requires `boardId`, `screenId` and `expectedRevision`. Available only with `renderSvg` and an output port. The renderer must return 1–8388608 bytes and MIME `image/svg+xml`. Returns `{ref, revision, mime}` only if the board still matches the pinned revision after rendering and storage. The host delivers this screen snapshot as a download. |

Nested linked roots and direct edits inside linked content are rejected. Instance root layout
remains editable. Host screen HTML patches preserve referenced handles and linked inner HTML.
Detach can repair older nested bindings. HTML definitions reject text overrides. Component writes
cap changed screen HTML at 256 KiB per screen and 2 MiB per operation (UTF-8).

HTML component writes require `CanvasHtmlPort.analyze` alongside the handled source scan. See the
[binding migration example](../../README.md#opt-into-html-source-analysis). Scan-only hosts retain
legacy text component writes. Property maps accept at most 64 keys.

`design.flow.link` takes the board revision, source screen and handle, and a stable hotspot ID.
Navigate and overlay require `targetId`. Back forbids it. The default trigger is click. Hover
is per handle, like click, while after-delay is unique per source screen and requires an integer
`delayMs` from 100 to 60000. Reusing the same ID replaces the previous record in place.
The default transition is instant. Dissolve, slide, push and smart require integer `durationMs`
from 1 to 2000 and easing from linear, ease-in, ease-out or ease-in-out. Slide and push also
require a left, right, up or down direction. Instant accepts only its kind. Flow reads preserve
optional fields as stored. The player resolves legacy duplicate triggers in stored order.
`stepFlow` applies a selected hotspot synchronously, including overlay back and missing-target
no-ops. Invalid trigger reuse, targets and directions report `canvas.flow.trigger`,
`canvas.flow.target` and `canvas.flow.transition` respectively.

Screen creation accepts `boardId`, `expectedRevision`, `title`, `frame` (`phone`, `tablet`
or `desktop`), `html`, optional `css`, optional integer `viewportWidth` (240–4096 CSS pixels),
and an optional `x`/`y` pair. The frame supplies the card dimensions and default viewport.
Placement defaults to the origin. Duplication accepts `boardId`, `expectedRevision`,
`screenId`, `screenRevision`, optional `title`, an optional `x`/`y` pair, and optional `links`.
Without coordinates, the tool seeks space on the source row, right then left, with a 32-unit
gap from scaled board cards that overlap vertically. Coordinates range from −100000 to 100000.

Both writes return `{ revision, screenId, screenRevision: 0 }`. There is a 50-active-screen
limit. `screen.elements` returns `screenRevision` (zero for older records). Copies retain
component bindings, viewport, CSS and screen metadata. `links` defaults to `none`. `copy`
allocates new outgoing hotspot IDs and keeps their targets. `self` also redirects self-targets
to the duplicate. Incoming links and the board start keep their original targets. Repair
broken source references before duplicating.

Both alignment tools return `{ revision }`. `screen.setGrid` accepts up to eight
`CanvasGrid` entries. Square grids use an integer `step` of 1–9999. Column and row
grids use a `count` of 1–64 and integer `margin` and `gutter` of 0–9999.
The tracks must have positive space in the screen's document viewport. A grid
can set `visible` and a six-digit hex `color`. `screen.setGuides` accepts up to
200 `CanvasGuide` entries with axis `x` or `y`, position from −100000 to 100000
and optional hex `color`. IDs are unique within each list. Duplicates and invalid
track geometry report `canvas.guides.duplicate` and `canvas.guides.fit`.
The `CanvasScreen` fields `grids` and `guides` are optional JSON metadata. They
leave screen HTML, CSS and thumbnail signatures intact.

`/board` exports `GuidesOverlay` and `GuidesOverlayProps`. The overlay takes a screen's
alignment metadata and its document-space width and height. `BoardCanvas` and `ScreenFrame`
accept optional `showRulers`, defaulting to false. Built-in cards draw the overlay below
marks, omit off-frame guides and suppress tracks that no longer fit. The scene driver
applies board zoom and pan to the card.

`GuidesPanel` accepts `selection` with `boardId`, `screenId`, `expectedRevision` and optional
`guides`. On save it calls `setGuides` with the complete replacement list. Host-controlled
`showRulers` and `onShowRulersChange` manage visibility independently of the command.

The host injects audit and confirmation through the existing executor. The host owns board isolation,
storage provisioning, run IDs, snapshot publication, offline asset resolution and artifact retention.
Restore approval is bound to the executor's principal and normalized command object, and still fails
if another writer advances the board before it commits. An expired confirmation is not reusable.

Canvas input errors from board, screen, handle, field and commit guards retain the executor's
`validation` classification and append `Details: canvas.<code>` to their message. The relevant
codes are `canvas.board.missing`, `canvas.screen.missing`, `canvas.handle.missing`,
`canvas.handle.duplicate`, `canvas.handle.unsafe`, `canvas.input.field`, `canvas.revision.stale`
and `canvas.commit.conflict`. For example, a disallowed style key names `style.background`.
Export failures distinguish `canvas.port.missing`, `canvas.port.invalid` and `canvas.port.failed`.
SVG renderer output uses `canvas.export.mime` and `canvas.export.bytes` for format and size failures.
Internal executor error reporting may replace export failure text with an incident reference.
An aborted execution retains the signal's cancellation reason at the command boundary.

`BoardStorePort.saveLayout` receives the current revision and must return success only after its
authorized commit. `subscribe` publishes complete snapshots, including remote edits. Thumbnail
writes must also compare the revision. Stored thumbnails remain valid while the screen's HTML, CSS,
title, viewport width and board tokens are unchanged. In read-only and AI-driven modes the editor does not emit
layout saves. Pass a `layoutRef` and await `flushLayout()` before closing the transport. A false
result means the revision conflicted and the host should keep the editor open or ask the owner to
reload. A normal unmount also starts a flush. Reconciliation applies authoritative updates outside local undo. The host binds image
placement and decides whether it is allowed in its current mode.

### Drawing SVG

`SketchEditorProps.onExportSvg(drawing: SketchSvgExport): Promise<void>` receives
`{ bytes: Uint8Array, mime: 'image/svg+xml' }` from the drawing editor. The action
requires this callback and `SketchEditorEnginePort.exportToSvg(options: SketchExportToSvgOptions)`.
The engine receives the live nondeleted elements, sanitized app state and scene files
used by PNG and returns an `SVGSVGElement`. The editor validates the serialized SVG
before invoking the callback. Unsupported markup, unresolved local references and
external references report `canvas.document.unsafe`. Render and save failures report
`canvas.port.failed`.

## HTML composition

`InteractiveHtmlEditor` is a ref-forwarding component. The host owns `html`, `onChange`, protection predicates,
embed descriptions and styling. The editor reads defining inputs once per mount. Call `flush()` on the ref before saving or unmounting.
`HtmlEditorEnginePort.mount` receives prepared inert source and `HtmlEditorSourceRangePort` indexes the exact supplied source.
Use the stock adapter when migrating the old editor, or the plain editor and source helpers when binding ports yourself.
The stock `findEditorBlockOpening` supplies exact offsets and the untouched opening-tag text for Admin's host kit.

## Page documents

Version 1 is `{ version: 1, catalogId, title, nodes, dataModel? }`. Each node is
`{ id, component, props, children?, label? }`. Node IDs are unique and stable, the root is
`root`, and child order is meaningful. Disconnected nodes, repeated parents, missing references
and cycles are refused. Props and the data model are JSON values. `normalizeCanvasRoot` translates
structural references without reassigning other IDs and refuses a collision with `root`.

`compileCanvas` validates the tree against the active catalog and emits `createSurface`,
`updateComponents` and, if a model is supplied, `updateDataModel`. `Row` and `Column` put ordered
IDs in `children`. `Card` and `Button` use one `child`. `Text` has no children. Other component names
must be admitted by host manifests. Custom containers supply a `CanvasChildSlot` that encodes
every structural child into the component's actual wire fields and a renderer adapter that
renders those IDs through the shared recursion. Raw wire child fields cannot override the tree.

`createCanvasCatalog` takes a named manifest snapshot and UI's `buildA2uiCatalogFromRegistry`
at composition. It returns the runtime catalog plus a query compatible with the daemon's
component catalog port. Search returns ranked metadata only. Describe serializes the actual
runtime Zod v3 props schema to JSON Schema. Discovery is not an authorization or mounting API.

`editCanvas` validates atomic insert, configure, move, remove and title edits. `rebaseCanvas`
compares object fields structurally and node identity by ID. If both sides append, it
preserves the order on each side. Between shared IDs, remote-only additions precede local-only
additions. Contradictory append orders, overlapping reorders and delete-versus-edit are conflicts.
Merged documents are validated again.

`CanvasPageStorePort.save` must compare and save in one atomic operation. A stale attempt returns
the current revision without writing. The editor keeps the draft, rebases compatible edits, and
requires another explicit save. For conflicts it offers copying the draft (when configured) or
discarding it to load the newer version. The host implements the same revision check for non-UI edits.

`ViewCanvas` binds a fresh interpreter to the injected renderer. Supply a new
`resolvedData` snapshot when live values change, or provide a synchronous `resolveData` port.
The host authorizes actions by opaque ID. `renderFailure` can render a typed issue instead of
the specific default notice. Preview skips resolved data and action dispatch, is inert before
hydration, and disables standard renderer inputs. Admitted host adapters must also honor the renderer's `interactive` flag
and avoid side effects in preview.

## Moved API inventory

| Symbol | Source |
|---|---|
| `AnnotationCanvas(props: AnnotationCanvasProps)` | [AnnotationCanvas.tsx](../../src/annotation-canvas/react/components/AnnotationCanvas.tsx) |
| `buildSubmitOptionRules(input: { canSubmit: boolean; sendDisabled: boolean })` | [rules.ts](../../src/annotation-canvas/rules.ts) |
| `clamp01({ value }: { value: number }, _optional: Record<string, never> = {})` | [rules.ts](../../src/annotation-canvas/rules.ts) |
| `compositeMarksOntoCanvas({ ctx, target, selectionBoxes, strokes, textMarks, outputWidth, outputHeight, scaleX, scaleY }: { ctx: CanvasRenderingContext2D; target: CaptureTarget \| null; selectionBoxes: readonly NormalizedRect[]; strokes: readonly Stroke[]; textMarks: readonly TextMark[]; outputWidth: number; outputHeight: number; scaleX: number; scaleY: number }, _optional: Record<string, never> = {})` | [drawing.ts](../../src/annotation-canvas/drawing.ts) |
| `computeDockPlacement(input: DockPlacementInput)` | [rules.ts](../../src/annotation-canvas/rules.ts) |
| `createFakeAnnotationCanvasPort(overrides: Partial<AnnotationCanvasPort> = {},)` | [dependencies.ts](../../src/annotation-canvas/dependencies.ts) |
| `deriveMarkKind(input: { hasTarget: boolean; hasVisualMark: boolean; })` | [rules.ts](../../src/annotation-canvas/rules.ts) |
| `dockPlacementEquals(a: DockPlacement, b: DockPlacement)` | [rules.ts](../../src/annotation-canvas/rules.ts) |
| `drawCaptureTarget({ ctx, scaleX, scaleY, target }: { ctx: CanvasRenderingContext2D; scaleX: number; scaleY: number; target: CaptureTarget \| null }, _optional: Record<string, never> = {})` | [drawing.ts](../../src/annotation-canvas/drawing.ts) |
| `drawNormalizedBox({ ctx, box, width, height }: { ctx: CanvasRenderingContext2D; box: NormalizedRect; width: number; height: number }, _optional: Record<string, never> = {})` | [drawing.ts](../../src/annotation-canvas/drawing.ts) |
| `drawTextMarks({ ctx, marks, width, height }: { ctx: CanvasRenderingContext2D; marks: readonly TextMark[]; width: number; height: number }, _optional: Record<string, never> = {})` | [drawing.ts](../../src/annotation-canvas/drawing.ts) |
| `mergeBounds({ rects }: { rects: ReadonlyArray<Rect \| null \| undefined> }, _optional: Record<string, never> = {})` | [rules.ts](../../src/annotation-canvas/rules.ts) |
| `mergeRects({ rects }: { rects: ReadonlyArray<Rect> }, _optional: Record<string, never> = {})` | [rules.ts](../../src/annotation-canvas/rules.ts) |
| `normalizedRectFromPoints(a: Point, b: Point)` | [rules.ts](../../src/annotation-canvas/rules.ts) |
| `rectsOverlap(a: Rect, b: Rect)` | [rules.ts](../../src/annotation-canvas/rules.ts) |
| `redrawStrokesAndBoxes({ ctx, strokes, drawingStroke, selectionBoxes, boxDraft, width, height, dpr }: { ctx: CanvasRenderingContext2D; strokes: readonly Stroke[]; drawingStroke: Stroke \| null; selectionBoxes: readonly NormalizedRect[]; boxDraft: NormalizedRect \| null; width: number; height: number; dpr: number }, _optional: Record<string, never> = {})` | [drawing.ts](../../src/annotation-canvas/drawing.ts) |
| `textFontSizePx({ frameHeight }: { frameHeight: number }, _optional: Record<string, never> = {})` | [drawing.ts](../../src/annotation-canvas/drawing.ts) |
| `useAnnotationCanvas(options: UseAnnotationCanvasOptions)` | [useAnnotationCanvas.ts](../../src/annotation-canvas/react/hooks/useAnnotationCanvas.ts) |
| `AnnotationAction`, `AnnotationSubmitDetail`, `AnnotationSubmitResult`, `CaptureFrameRect`, `CaptureTarget`, `DockPlacement`, `DrawDockLayout`, `DrawDockSide`, `DrawToolbarElement`, `MarkTool`, `NormalizedRect`, `Point`, `PreviewSnapshot`, `Rect`, `Stroke`, `TextMark` | type; [types.ts](../../src/annotation-canvas/types.ts) |
| `AnnotationCanvasController`, `MarkToolOptionController`, `SubmitOptionController`, `TextMarkController`, `UseAnnotationCanvasOptions` | type; [useAnnotationCanvas.ts](../../src/annotation-canvas/react/hooks/useAnnotationCanvas.ts) |
| `AnnotationCanvasIconName` | type; [icons.tsx](../../src/annotation-canvas/react/components/icons.tsx) |
| `AnnotationCanvasPort` | type; [ports.ts](../../src/annotation-canvas/ports.ts) |
| `AnnotationCanvasProps` | type; [AnnotationCanvas.tsx](../../src/annotation-canvas/react/components/AnnotationCanvas.tsx) |
| `CanvasContentWrapperNode`, `CanvasStyling` | type; [canvas-style.ts](../../src/html-editor/canvas-style.ts) |
| `CanvasEmbedPlaceholderDescriptor` | type; [canvas-embed-placeholders.ts](../../src/html-editor/canvas-embed-placeholders.ts) |
| `DEFAULT_ANNOTATION_CANVAS_ICONS` | const; [icons.tsx](../../src/annotation-canvas/react/components/icons.tsx) |
| `DRAW_DOCK_GAP`, `DRAW_DOCK_MARGIN`, `DRAW_DOCK_MIN_HEIGHT`, `DRAW_DOCK_MIN_WIDTH`, `MARK_TOOL_OPTION_RULES` | const; [rules.ts](../../src/annotation-canvas/rules.ts) |
| `DockPlacementInput`, `MarkToolOptionRule`, `SubmitOptionRule` | type; [rules.ts](../../src/annotation-canvas/rules.ts) |
| `STROKE_COLOR`, `STROKE_WIDTH`, `TARGET_COLOR` | const; [drawing.ts](../../src/annotation-canvas/drawing.ts) |

### Source analysis

`CanvasSourceAnalysis.nodes` follows parsed tree pre-order. A node's `parent` is a zero-based
node index or null. Attributes and direct text are parser-decoded. Source ranges are half-open
UTF-16 offsets into the original HTML. Implied elements may lack an opening or an outer range.
Raw text, RCDATA, foreign, template and recovered elements have no analysis inner range.
`problems` reports parser diagnostics and recovered nodes with a code, message and a range when
available. Analysis is inspection metadata. A handled edit still needs a range from the host scan.

### Layout panel

`ComponentPanel` takes a controlled `CanvasSnapshot`, a selected `{ screenId, handle }`,
and host labels. It accepts an optional `CanvasHtmlPort` to verify swap targets
with the same rules as the writer. Forward its typed `{ toolId, input }` commands
for setting props, resetting one prop, selecting a variant, or detaching through
the host executor. The writes use the snapshot's revision and receive an abort
signal. On success, refresh the snapshot through `onSaved`. Detach preserves the
saved screen HTML.

`LayoutPanel` takes the current `{ boardId, screenId, handle, revision }` selection
or `null`. Use stable `readLayout(input, { signal })` and `setLayout(input, { signal })`
callbacks backed by the host executor. The panel reads authored declarations and
the optional measured box. Its native form submits one command with the verified
board revision. The unchanged choice omits that part of the command.

After a successful write, use `onSaved({ revision })` to publish the refreshed
selection revision, which triggers a fresh layout read. Publish revision changes
from other writers too. The panel keeps a failed draft for the same element and
requires an explicit submission to try it again at the refreshed revision.

### Lint panel

`LintPanel` takes a controlled `scope` containing the board ID, optional screen ID,
and current revision, or `null` to suspend reads. Its typed `lint(input, { signal })`
callback uses the host's authorized executor. Scope changes clear findings and cancel
the previous read. Results must match the current revision. Host labels cover the
read states, per-screen check coverage, severity, and truncation.

Navigation calls `onJump({ screenId, handle })` for a handle the host confirms is
uniquely selectable via `canJump`. The panel blocks handles flagged as duplicate,
unsafe, or unstable anywhere in their screen's findings. Screen-level findings
show navigation as unavailable.

### Screen inspection

`InspectPanel` takes a host-controlled selection with the current board revision, or `null`.
Its typed `inspect(input, { signal })` callback must use the host's authorized executor.
The panel passes only the board ID, screen ID and handle to the callback. On selection or
revision changes it clears the old result immediately, aborts the old read and checks the
returned address and revision. Hosts supply labels for pending, failed and missing-measurement
states. A failed read offers keyboard-accessible retry. An optional pure `formatColour`
callback formats computed `color` and `background-color` display text.

`design.screen.inspect` accepts only `boardId`, `screenId` and `handle`. Each is a nonempty
identifier of at most 300 characters without control characters. The usual host policy applies.

`CanvasScreenInspection` returns `revision`, `screenId`, `handle`, `ancestors`,
`ancestryComplete`, `declarations`, `references`, `matches` and an optional `instance`.
Declarations retain source order, duplicates, comments in values and an explicit `important` flag.
Custom property names preserve case. References list each CSS `var()` occurrence, including
fallbacks, and include a `value` only for an exact board-token name match. Matches are probable
associations between a whole literal and a compatible token type. All matching token names are
returned. Parser ancestry follows the recovered HTML tree. Scan-only ancestry includes confirmed
enclosing handled ranges and is marked incomplete. The command creates no checkpoint.

The optional `CanvasMeasurePort.measure({ board, principal, screenId, handles }, { signal })` takes
up to 500 distinct handles and returns exactly one `CanvasMeasurement` for each. The box is in
document CSS pixels, with finite coordinates and nonnegative dimensions. Styles are bounded computed
longhands for the box model, layout, typography and colour. Inspection returns the requested row
as `computed` with `measurementCoverage: 'computed'`. An unbound host returns `'unbound'` and omits
the row. Invalid rows and stale completion fail the read.

`createBrowserMeasure({ document, resolveDocument }, { timeoutMs })` takes a host-resolved
`BrowserOfflineSource` tied to the authorized board, principal, screen and revision. The resolver
composes the current revision's HTML, CSS and tokens. The adapter verifies that identity, checks
`assertCurrent` before and after layout, and uses one script-disabled, offline iframe per call.
The default and maximum deadline is 15000 ms. It covers resolution, frame load, fonts and readback.

### Offline screen snapshot SVG

`createBrowserSvg({ document, resolveDocument }, { timeoutMs })` returns the optional
`CanvasRenderPort.renderSvg` method. It uses the measurement resolver and deadline contract.
Each result is UTF-8 XML with MIME `image/svg+xml` and the pinned viewport dimensions.
The adapter reconstructs inert structural XHTML, text and computed layout, typography and solid
paint inside an SVG `foreignObject`. It accepts bounded embedded PNG and JPEG images with verified
signatures and dimensions. The board and capture adapters accept an optional map of approved SVG and
font bytes keyed by the authored reference. The browser decodes SVG images into bounded PNG pixels
for the download. Font faces with a single embedded font source travel with the snapshot.
Clipping and scroll containers, unresolved fonts, unsupported visible markup and artwork
effects such as generated content, image backgrounds and transforms fail with
`canvas.export.unsupported`. Blocked documents use `canvas.document.unsafe`.
Serve the **Screen snapshot SVG** as a download for compatible browsers. The separate
**Drawing SVG** export preserves sketch paths.

### Screen lint

`design.screen.lint` accepts only `boardId` and optional `screenId`. Omit the screen
to check the whole board. The read-only `CanvasScreenLint` contains the board revision,
ordered findings, coverage per screen and `truncated` (true if findings exceed 500).
Diagnostics follow board screen order and source position, then rule code. Links
with unresolved handles follow the screen's authored findings in handle order.
Whole-board reads include links with missing source screens after the active screens.
Finding codes cover duplicate, unsafe and unstable handles, missing alt and names,
dangling hotspots and unambiguous inline token drift. Missing alt/name and token
suggestions are heuristic warnings. Source coverage is `full` with source analysis,
`handled` with a scan-only port or `unsafe` when source recovery limits confidence.
The optional `CanvasLintPort.check({ board, principal, screenId }, { signal })`
returns `{ contrast, samples, audit? }`. Each sample has a unique handle and either a ratio
from 1 through 21 with `largeText`, or `ratio: 'unknown'`. The port returns at
most 500 samples, and an unchecked screen returns an empty array. The tool checks
the board pin around the call and skips browser checks for unsafe source.

`createBrowserLint({ document, resolveDocument }, { timeoutMs })` shares the
offline measurement lifecycle, including the identity checks, font wait and
deadline. It samples visible direct text and reads solid sRGB foreground and
ancestor backgrounds. Gradients, images, transparent page backdrops and unsupported
compositing yield `canvas.lint.contrast-unknown`. The calculation covers ancestor
paint and excludes overlapping elements and generated content. Ratios below 4.5
for ordinary text or below 3 for large text yield `canvas.lint.contrast`. Large
text is at least 24 CSS pixels, or at least 14 points at weight 700 or above.
The tool compares the original ratio before formatting.

`createBrowserLint` can run `BrowserAuditPort.run({ document, signal })` in the same frame and deadline.
The optional port returns at most 500 `{ rule, handle? }` rows, one per failing node. A missing array
records unavailable audit coverage. An empty array records a completed audit without violations.
The tool validates handles against pinned source and issues `canvas.lint.audit.<rule>` findings without
source snippets.

### Authored screen layout

`design.screen.layout` accepts `boardId`, `screenId` and optional `handle`. It returns the
board `revision` and ordered `entries` with each element’s `handle`, `mode`, `sizing`,
`position` and authored `declarations`. Unrecognized patterns report `unknown`.
Declarations include authored direction, wrapping, gap, padding and tracks when present.
The read creates no checkpoint.

`design.screen.setLayout` also requires `expectedRevision` and `handle`. Supply a
`container`, a `child`, or both. Container options are:

- `{ mode: 'stack', direction?, wrap? }` defaults to a row without wrapping.
- `{ mode: 'grid', columns, rows? }` creates 1–24 equal tracks on either explicit axis.
  Omit `rows` for automatic rows.
- `{ mode: 'none' }` resets the managed container layout to block.

Stack and grid accept optional `gap`, `padding`, `align` and `justify`. Their defaults
are zero gap and padding, stretch alignment and start justification. The values for
`align` are `start`, `center`, `end` and `stretch`. The values for `justify` are
`start`, `center`, `end` and `space-between`.

For child sizing, use `{ sizing: 'hug' }` to fit content, `{ sizing: 'fill' }`
to stretch into the available space, or `{ sizing: 'fixed', width, height }` to
set both dimensions. Child-only sizing preserves the element’s display. Numeric lengths
use integer CSS pixels from 0 to 9999. A successful write returns the new `revision`.
An edit without a container or child returns `canvas.layout.empty`. A conflicting
authored declaration returns `canvas.layout.conflict` with the affected property and handle.

### Screen constraints

`design.screen.setConstraints` accepts `boardId`, `expectedRevision`, `screenId`, `handle`
and `position`. `absolute` requires `horizontal` and `vertical` pins:

- `{ pin: 'start' | 'end', offset }` uses a signed CSS-pixel offset from −100000 to 100000.
- `{ pin: 'center' }` uses a 50% start edge and its own −50% translation.
- `{ pin: 'stretch', start, end }` uses integer CSS pixels from 0 to 9999.
- `{ pin: 'scale', start, end }` uses percentages from 0 to 100 whose sum is below 100.

Stretch and scale set the corresponding dimension to `auto`. The containing block comes
from CSS, typically the nearest positioned ancestor. Use `relative` on the intended parent
to establish the block. `static` and `relative` take no axes and clear physical edges and
the command’s own translation. The command preserves authored `transform`. Authored
`translate` and conflicting inset declarations return `canvas.layout.conflict`. A scale sum
of 100 or more returns `canvas.constraints.scale`.

`design.screen.layout` resolves inline priorities before decoding recognizable anchors.
It returns `measurementCoverage: 'computed'` with document CSS-pixel boxes when the host
binds `measure`, or `'unbound'` for an authored-only read. Unfiltered screens without
handles return an empty `entries` array.

### Board snap math

`CanvasSnapPort.snap({ axis, moving, targets, threshold })` receives scalar board coordinates on
one axis and returns `{ delta, hits }`, with `{ movingIndex, targetIndex }` for each aligned pair.
Ties prefer the earliest moving anchor, then the earliest target. A miss returns zero delta and
empty hits. `snapAxis(port, { axis, moving, targets, zoom })` uses the inclusive threshold
`5 / zoom` and rejects invalid port results with `canvas.port.invalid`.

`projectGuideAnchors(frame, guides, axis)` clips document guides to the projected frame and
returns board-unit targets. The host applies viewport zoom and pan for display.
`equalGap({ before, moving, after })` takes three axis ranges and reports the correction and
resulting equal gap when the moving range lies between its neighbors.
`measure({ from, to })` returns signed `dx`, `dy` and Euclidean `distance`.
The universal `/adapters/grida-snap` entry offers `createGridaSnap()` using the optional
`@grida/cmath` peer. These helpers calculate geometry without scene writes.

`BoardCardDrag` contains the gesture kind, proposed scene elements for the entire selection,
and the board viewport. An editable custom surface can opt in with
`BoardScenePort.supportsDragAdjustment` and `BoardCanvasProps.snap`. Apply the result of
`adjustCardDrag(drag)` once before moving the group. Native surfaces instead report their
current geometry through `onCardDrag(drag)`. Both callbacks take `null` to clear drag feedback
on release or cancellation. Only managed card translations participate. Layout persistence
continues through the existing scene change callback and board revision check.

## Browser prototype entry

`@jini-ai/canvas/prototype` exports `PrototypePlayer` and the
`PrototypePlayerProps`, `PrototypeMeasureRequest` and `PrototypePlayerError`
types. The host pins `board` and resolves an offline body through
`documents.resolveDocument({ board, screen })`. The player passes that same
body, viewport, screen, literal handles and abort signal to `measure`.
Use one measurement row per handle with unscaled CSS pixel coordinates.

The player uses the first stored link for each trigger and handle, and the
first timed link per screen. Back dismisses an overlay before returning to the
previous screen. Revision changes cancel in-flight measurement and timers.
`onError` receives coded errors, including `canvas.flow.start` when the start
screen is missing and `canvas.flow.cycle` when a timed path returns to a visited
screen. Playback steps update local state and do not save the board.

The optional `transition: CanvasTransitionPort` prop overrides the native
animation adapter. Its `run` method accepts a `CanvasTransitionRequest` with
`from` and `to` parent wrappers, link transition metadata, `matches`, an abort
signal and an idempotent async `commit`. The player can reuse the same wrapper
for both snapshots. Await `commit()` before reading destination geometry.
For smart navigation between base screens, `CanvasTransitionMatch` pairs the
CSS pixel boxes of exact shared handles in their respective viewports. The list
has at most eight pairs. Missing, duplicate, clipped or overlapping regions
produce an empty list and the native adapter uses dissolve. It captures the
matched regions in clipped inert preview copies and masks those regions in the
base snapshots. Instant links and reduced motion bypass the port. When the
adapter fails or is cancelled, playback still commits once.

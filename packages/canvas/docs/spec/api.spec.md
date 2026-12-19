# Canvas API

The root exposes design commands and compiles without DOM types. It loads without React, drivers or editor vendors.

| Entry | Public contract |
|---|---|
| Root | `createDesignCanvas`, `designCommandSchemas`, `stepFlow`, snapshot and checkpoint contracts, storage/source/render/artifact/path-ops ports |
| `/board` | `BoardCanvas`, `ScreenFrame`, scene projection/reconciliation, scene and document ports |
| `/sql` | `createSqlCanvasStore`, `createSqlBoardStore`, `canvasMigrations` over an injected SQLite or PostgreSQL kernel |
| `/adapters/browser-capture` | `createBrowserCapture`, `createBrowserCaptureScreenshot`, `createBrowserInspect`, `createBrowserLayout`, `createBrowserCaptureSvg` and `createBrowserLint` for isolated PNG and SVG capture, element measurement, headless geometry and contrast measurement |
| `/sketch-editor` | `SketchEditor` with explicit `dependencies.engine`, scene contracts and save/export hooks |
| `/annotation-canvas` | `AnnotationCanvas`, mark/drawing contracts and host capture/submission port |
| `/html-editor` | `InteractiveHtmlEditor` with explicit `dependencies`, the HTML lifecycle hook, parser-indexed source helpers and integrity errors |
| `/views/core` | `CanvasDocument`, `createCanvasCatalog`, `validateCanvas`, `compileCanvas`, `editCanvas`, `rebaseCanvas`, `normalizeCanvasRoot` |
| `/views` | `ViewCanvas`, `CanvasEditor`, and renderer, editor, palette, settings, action and revision ports |
| `/adapters/excalidraw` | Stock engine, `SketchEditor` with its default engine and an optional override, and `useWiredSketchSaveWorkflow` |
| `/adapters/grapesjs` | Stock engine and range parser, bound editor and source utilities and an object-form stock editor hook |
| `/inspect` | `InspectPanel` for box model, inline CSS, token matches and injected colour formats |
| `/adapters/grida-snap` | `createGridaSnapPort` and the `CanvasSnapPort` contract used by the vendor-free guides overlay |
| `/adapters/paper` | `createPaperPathOps` for headless vector boolean and stroke-outline geometry |
| `/adapters/axe` | `createAxeAudit` over an injected axe-core instance and the offline screen frame |

## Canvas editor composition

`SketchEditorEnginePort` binds sketch rendering and image export. `HtmlEditorEnginePort` mounts prepared
inert source and `HtmlEditorSourceRangePort` supplies authored source offsets. `AnnotationCanvasPort`
keeps preview capture host-owned. Use the stock editor adapters at the host composition root, or pass
your own ports. The Canvas root does not load any editor peers.

## Design Canvas host composition

| Port | Host responsibility |
|---|---|
| `CanvasStore` | Immutable asynchronous snapshots, compare-and-swap writes, and atomic before/after checkpoint records. |
| `CanvasHtmlPort` | Stable outer, inner and text ranges from the host's source parser. Bind the Vibecoding Node parser at composition. |
| `CanvasRenderPort` | Resolve a pinned screen or host-composed board to PNG, PDF or SVG without accepting a caller URL. |
| `CanvasOutputPort` | Store authorized bytes by board and revision, returning only an opaque reference. |
| `BoardStorePort` | Snapshot subscription, authorized revision-fenced layout and thumbnail persistence. |
| `BoardScenePort`, `BoardDocumentPort` | Editor surface, non-undoable reconciliation and isolated host-owned screen/asset rendering. |
| `CapturePageScreenshot` | Resolve an authorized offline page and verify its revision before returning bounded PNG bytes. |
| `CanvasInspectPort` | Measure one handled element in an authorized offline document and return its box and computed styles. |
| `CanvasLayoutPort` | Measure requested handles in an authorized offline document and return their boxes; flexbox and grid stay with the browser until a headless engine is adopted. |
| `CanvasPathOpsPort` | Headless vector geometry for boolean operations and stroke outlines. `/adapters/paper` implements it. |

## Design commands

| IDs under `design.` | Rules |
|---|---|
| `checkpoint.list/diff/restore` | Report status/revisions and stable-ID additions, removals, and changes. Restore is a new compare-and-swap write after the executor's scoped, time-limited human confirmation. |
| `flow.link/unlink/setStart/read` | An identified hotspot points to a handled source element. Navigate, back and one overlay are state transitions, not script execution. |
| `screen.elements/patchElement/setViewport` | Source ranges come from the injected parser. Duplicate handles are rejected for edits. Text is escaped and must be on a leaf. Layout edits use allowlisted keys and values. |
| `component.create/update/bind/detach/list` | Board-local linked text definitions. Attached elements may override their text, and detach materializes the current value. |
| `component.setProps` | Components may also define HTML with typed `data-prop` slots. Each call updates only the supplied instance values. Text is escaped and boolean values toggle `hidden` (true shows). Definition updates must accept all stored values. Replacing inner HTML must preserve handles referenced by instances and hotspots and cannot introduce duplicate handles. Detach keeps the rendered HTML. |
| `token.list/set` | Typed board-local CSS variables. The host injects them into screen and board rendering. |
| `board.arrange/saveLayout` | Arrange stable IDs using board-space coordinates, scale, or explicit base dimensions. The UI uses the same revision fence and injects its drawing save port. Host policy must restrict direct layout saves to human editor sessions. |
| `export.png/pdf`, `markup.capture` | Pin by board, principal and expected revision. Return opaque references only. Markup geometry is CSS pixels from the origin, with scale and an explicit truncation flag. |
| `screen.inspect` | Inspect reports inline declarations, exact and probable token matches, handled ancestors and a linked instance; a bound inspect port adds the computed box and styles. |
| `screen.setLayout/setConstraints/layout` | Translate Figma auto layout and constraints into allowlisted CSS: stack or grid containers, hug, fill or fixed children, and absolute pins with px or percentage edges. The read-back derives one mode, sizing and constraint pair per handle, with measured boxes only when the host binds a layout port. |
| `screen.create/duplicate/remove/explore` | Create validates the supplied HTML and places the frame with board geometry. Duplicate deep-copies under a new stable ID, keeps element handles and copies hotspots, optionally re-targeting self-links. Remove also drops its hotspots and instances and reassigns or clears the start screen. Explore makes one to six side-by-side copies in a single revision. |
| `screen.setGrid/setGuides` | Grids and guides validate counts, ranges, colors and stable IDs, then replace the screen's optional lists. |
| `export.svg` | Pin by board, principal and expected revision and return an opaque reference to the SVG artifact. |
| `vector.create/boolean` | Create a vector item from SVG path data, or combine vector operands with the injected path-ops port. Boolean replaces the operands with the result in the same checkpointed write. |
| `screen.lint` | Lint reports revision-pinned token drift, alt text, accessible names, handle problems, dangling hotspots, and optional port-measured contrast and axe findings; each names its screen and handle where patchElement can address it. |

The host injects audit and confirmation through the existing executor. The host owns board isolation,
storage provisioning, run IDs, snapshot publication, offline asset resolution and artifact retention.
Restore and screen-removal approval is bound to the executor's principal and normalized command
object, and still fails if another writer advances the board before it commits. An expired
confirmation is not reusable.

`BoardStorePort.saveLayout` receives the current revision and must return success only after its
authorized commit. `subscribe` publishes complete snapshots, including remote edits. Thumbnail
writes must also compare the revision. Stored thumbnails remain valid while the screen's HTML, CSS,
title, viewport width and board tokens are unchanged. In read-only and AI-driven modes the editor does not emit
layout saves. Pass a `layoutRef` and await `flushLayout()` before closing the transport. A false
result means the revision conflicted and the host should keep the editor open or ask the owner to
reload. A normal unmount also starts a flush. Reconciliation applies authoritative updates outside local undo. The host binds image
placement and decides whether it is allowed in its current mode.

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

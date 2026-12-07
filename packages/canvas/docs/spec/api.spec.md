# Canvas API

The root currently exports no commands. It compiles and loads without DOM types, React, or drivers.

| Entry | Public contract |
|---|---|
| `/sketch-editor` | `SketchEditor` with explicit `dependencies.engine`, scene contracts and save/export hooks |
| `/annotation-canvas` | `AnnotationCanvas`, mark/drawing contracts and host capture/submission port |
| `/html-editor` | `InteractiveHtmlEditor` with explicit `dependencies`, the HTML lifecycle hook, parser-indexed source helpers and integrity errors |
| `/adapters/excalidraw` | Stock engine, `SketchEditor` with its default engine and an optional override, and `useWiredSketchSaveWorkflow` |
| `/adapters/grapesjs` | Stock engine and range parser, bound editor and source utilities with their original calling conventions |

## HTML composition

`InteractiveHtmlEditor` is a ref-forwarding component. The host owns `html`, `onChange`, protection predicates,
embed descriptions and styling. The editor reads defining inputs once per mount. Call `flush()` on the ref before saving or unmounting.
`HtmlEditorEnginePort.mount` receives prepared inert source and `HtmlEditorSourceRangePort` indexes the exact supplied source.
Use the stock adapter when migrating the old editor, or the plain editor and source helpers when binding ports yourself.
The stock `findEditorBlockOpening` supplies exact offsets and the untouched opening-tag text for Admin's host kit.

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

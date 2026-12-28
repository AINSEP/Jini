export {
  CANVAS_ROOT, canvasRootId, normalizeCanvasRoot,
  type CanvasCatalog, type CanvasChildSlot, type CanvasDocument, type CanvasFailure,
  type CanvasIssue, type CanvasIssueCode, type CanvasJsonObject, type CanvasNode, type CanvasResult,
} from './document.js';
export { compileCanvas, validateCanvas, type CanvasCompilation } from './validate.js';
export { rebaseCanvas, type CanvasAppendOrder } from './rebase-canvas.js';
export { canvasParent, editCanvas, type CanvasEdit } from './canvas-draft.js';
export {
  createCanvasCatalog, type CanvasCatalogBuilder, type CanvasCatalogDescription,
  type CanvasCatalogQuery, type CanvasCatalogSearchHit, type CanvasComponentManifest,
} from './catalog.js';
export type { CanvasZodSchema } from './json-schema.js';
export {
  canvasPropsSchema, canvasPropsProblems, type CanvasPropsProblem, type CanvasPropsSchema,
} from './props-schema.js';
export {
  createCustomViews, materializeCustomView,
  type CustomViewBase, type CustomViewBinding, type CustomViewKey, type CustomViewSnapshot, type CustomViewStore,
} from './custom-view.js';
export { createCustomViewToolRegistrations } from './custom-view-tools.js';

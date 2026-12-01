export { InteractiveHtmlEditor } from './react/components/InteractiveHtmlEditor.js';
export type { InteractiveHtmlEditorHandle } from './react/components/InteractiveHtmlEditor.js';

export type { CanvasStyling } from './canvas-style.js';

export { detectEditorBlocks, prepareEditorSource, findEditorBlockOpening } from './editor-blocks.js';
export type { PreparedEditorSource } from './editor-blocks.js';
export { EditorSourceError, isEditorSourceError, registerProtectedElementType } from './protected-elements.js';
export { serializeEditorSource } from './editor-serialization.js';

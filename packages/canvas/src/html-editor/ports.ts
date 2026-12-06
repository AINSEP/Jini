import type { Editor } from '../adapters/grapesjs/types.js';
import type { CanvasStyling } from './canvas-style.js';
import type { PreparedEditorSource } from './editor-blocks.js';
import type { InteractiveEditorOptions } from './react/hooks/useInteractiveHtmlEditor.js';
import type { HtmlEditorSourceRangePort } from './source-splice.js';

export interface HtmlEditorMountInput {
  container: HTMLElement;
  sourcePlan: PreparedEditorSource;
  canvasStyling: CanvasStyling;
}

export interface HtmlEditorEnginePort {
  /** Mounts the editor over already-prepared inert source, with protected atom handling. */
  mount(required: HtmlEditorMountInput, optional?: InteractiveEditorOptions): Editor;
}

export interface HtmlEditorDependencies {
  engine: HtmlEditorEnginePort;
  sourceRanges: HtmlEditorSourceRangePort;
}

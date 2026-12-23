import grapesjs from 'grapesjs';
import type { Editor } from './types.js';
import { buildCanvasStyleConfig } from '../../html-editor/canvas-style.js';
import { registerProtectedElementType } from '../../html-editor/protected-elements.js';
import { disableActiveTextEditing, type InteractiveEditorOptions } from '../../html-editor/react/hooks/useInteractiveHtmlEditor.js';
import type { HtmlEditorDependencies, HtmlEditorMountInput } from '../../html-editor/ports.js';
import { parse5SourceRanges } from '../parse5/source-ranges.js';

/** Bold/italic/link only. GrapesJS's other built-in RTE actions (underline, strikethrough, wrap) are
 *  omitted, not merely unconfigured, by naming exactly these three rather than leaving the default
 *  action list in place. */
const RTE_ACTIONS = ['bold', 'italic', 'link'];

function initInteractiveHtmlEditor(
  { container, sourcePlan, canvasStyling }: HtmlEditorMountInput,
  options: InteractiveEditorOptions = {},
): Editor {
  return grapesjs.init({
    container,
    height: '100%',
    fromElement: false,
    components: sourcePlan.html,
    storageManager: { type: 'none' },
    // GrapesJS defaults this to `true` and, off localhost, posts usage data to app.grapesjs.com.
    telemetry: false,
    // GrapesJS otherwise adds a Font Awesome stylesheet from a public CDN to the host page. Nothing
    // this setup renders uses it: toolbar icons are inline SVG and there are no panels or blocks.
    cssIcons: '',
    panels: { defaults: [] },
    blockManager: { blocks: [] },
    richTextEditor: { actions: RTE_ACTIONS },
    // Both default to `true`: avoidInlineStyle moves styles into ID rules; forceClass converts
    // them to .cNNNN rules even with avoidInlineStyle disabled, including on untouched elements.
    // Keep authored styles inline for structural saves (Bug C in this repo's `pages-redo` plan).
    // serializeCleaned's JSON CSS export is the other half; the splice path already keeps bytes.
    avoidInlineStyle: false,
    forceClass: false,
    canvas: buildCanvasStyleConfig({ ...canvasStyling, css: [canvasStyling.css, sourcePlan.canvasCss].filter(Boolean).join('\n') }),
    // Structural export can only preserve whitespace gaps the parser retained in the model.
    parser: { optionsHtml: { allowScripts: false, keepEmptyTextNodes: true } },
    plugins: [(editor: Editor) => registerProtectedElementType({ editor, sourcePlan, sourceRanges: parse5SourceRanges }, {
      onRequestEditHtml: options.onRequestEditHtml, editHtmlLabel: options.translate?.('Edit HTML'),
      beforeRequestEditHtml: () => disableActiveTextEditing(editor), onSerializationError: options.onSerializationError,
    })],
  });
}

export const grapesJsHtmlEditorDependencies: HtmlEditorDependencies = {
  engine: { mount: initInteractiveHtmlEditor },
  sourceRanges: parse5SourceRanges,
};

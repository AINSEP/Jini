import { forwardRef, useImperativeHandle, type CSSProperties } from 'react';
import 'grapesjs/dist/css/grapes.min.css';
import type { CanvasEmbedPlaceholderDescriptor } from '../../canvas-embed-placeholders.js';
import type { CanvasStyling } from '../../canvas-style.js';
import { useInteractiveHtmlEditor, type InteractiveEditorOptions } from '../hooks/useInteractiveHtmlEditor.js';

/**
 * @file A visual, click-into-text editing surface for a bespoke HTML document, built on GrapesJS
 * (MIT). Renders `html` like a live preview but lets the operator click into rendered text and edit
 * it in place, with a small Rich Text Editor toolbar (bold/italic/link) — not a structured-document
 * editor: `html` in, edited `html` out via `onChange`, the same contract as an HTML source
 * `<textarea>`. See `react/hooks/useInteractiveHtmlEditor.ts` for why this is uncontrolled
 * (mount-once) rather than reacting to `html`/`isProtectedElement` prop changes after construction.
 *
 * **Scope: text editing, basic formatting, and GrapesJS's own block move/copy/delete.** Selecting a
 * block shows GrapesJS's selection toolbar (move, copy, delete) and Delete removes it; the owner kept
 * these on purpose (2026-09-23). A text edit is saved as a byte-minimal splice of the original
 * `html`; a block move/copy/delete falls back to a cleaned full re-serialization, with a dev warning
 * naming the category (see `../../editor-serialization.ts`). No Style Manager, Layers panel or block
 * library is enabled (`panels: { defaults: [] }`, `blockManager: { blocks: [] }` in the hook).
 *
 * **`GJS_STYLE_VARS` below is a consequence of that same choice, not a separate styling decision.**
 * GrapesJS's own vendor CSS unconditionally reserves layout space for the default chrome this
 * component turns off — `.gjs-cv-canvas`'s width is `calc(100% - var(--gjs-left-width))` (default
 * `15%`, for a left Layers/Blocks column that never renders here) and its top offset is
 * `var(--gjs-canvas-top)` (default `40px`, for a top panel bar that also never renders) — confirmed
 * live by measuring the rendered canvas: it sat 197px narrower than its own wrapper at a 1300px
 * wrapper width, exactly `15%`. Left un-overridden, every host gets a dead gray gap on the canvas's
 * right and top edges. Zeroing both variables, scoped to this component's own wrapper via inline
 * style (cascades to the GrapesJS-owned descendants below it), is this component's responsibility to
 * get right once — not something every host integrating it should have to rediscover and patch in
 * its own stylesheet.
 *
 * Host predicates and labels identify protected embeds; canvas styling and decoration are
 * applied after source preparation. See `canvas-content-wrapper.ts` for the model/DOM boundary.
 */
export interface InteractiveHtmlEditorProps extends InteractiveEditorOptions {
  /** The document to load into the editor. Read once, at mount — see this file's header and
   *  `react/hooks/useInteractiveHtmlEditor.ts` for why. */
  html: string;
  /** Fires with the editor's current serialized HTML on every content edit. Does not persist
   *  anything itself — the caller decides when/whether to save, same as an HTML source textarea's
   *  `onChange`. A host that saves or unmounts should `await ref.flush()` first, to sync an RTE
   *  session that is still open — see `InteractiveHtmlEditorHandle`. */
  onChange: (html: string) => void;
  className?: string;
  /** Adds host-owned atomic blocks to runtime protection. Read once at mount; blocks remain
   * selectable for deliberate move/copy/delete and HTML navigation. */
  isProtectedElement?: (el: Element) => boolean;
  /** Host document styles and wrapper, read once at mount and excluded from saved HTML. */
  canvasStyling?: CanvasStyling;
  /** Labels host-owned embed markers for canvas cards. Undefined leaves a marker untouched.
   * Read once at mount; runtime/native cards work without it. */
  describeEmbedPlaceholder?: (el: Element) => CanvasEmbedPlaceholderDescriptor | undefined;
}

/** See this file's header for why these exist: they zero out layout space GrapesJS's default CSS
 *  reserves for chrome this component never renders (`panels: { defaults: [] }`). */
const GJS_STYLE_VARS = {
  '--gjs-left-width': '0px',
  '--gjs-canvas-top': '0px',
} as CSSProperties;

/** Imperative handle exposed via `ref`. A host calls `flush()` right before it saves or unmounts, to
 *  sync an open RTE session's still-pending edit into `onChange` first — see `onChange`'s own doc and
 *  `useInteractiveHtmlEditor`'s `flush` for the full rationale (GrapesJS only syncs an RTE session's
 *  text on close, never on every keystroke). Resolves the flushed HTML, or `undefined` when nothing
 *  had changed since mount. */
export interface InteractiveHtmlEditorHandle {
  flush(): Promise<string | undefined>;
}

export const InteractiveHtmlEditor = forwardRef<InteractiveHtmlEditorHandle, InteractiveHtmlEditorProps & { useInteractiveHtmlEditorHook?: typeof useInteractiveHtmlEditor }>(
  function InteractiveHtmlEditor(
    { html, onChange, className, isProtectedElement, canvasStyling, describeEmbedPlaceholder, onRequestEditHtml, translate, onSerializationError, report, useInteractiveHtmlEditorHook = useInteractiveHtmlEditor },
    ref,
  ) {
    const { containerRef, flush, sourceError } = useInteractiveHtmlEditorHook(
      html,
      onChange,
      isProtectedElement,
      canvasStyling,
      describeEmbedPlaceholder,
      { onRequestEditHtml, translate, onSerializationError, report },
    );
    useImperativeHandle(ref, () => ({ flush }), [flush]);
    const wrapperClassName = className ? `interactive-html-editor ${className}` : 'interactive-html-editor';
    return <div ref={containerRef} className={wrapperClassName} style={GJS_STYLE_VARS}>{sourceError && <p role="alert">{sourceError}</p>}</div>;
  },
);

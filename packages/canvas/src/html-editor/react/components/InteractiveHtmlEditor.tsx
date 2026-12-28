import { forwardRef, useImperativeHandle, useState, type CSSProperties } from 'react';
import type { HtmlEditorDependencies } from '../../ports.js';
import type { CanvasEmbedPlaceholderDescriptor } from '../../canvas-embed-placeholders.js';
import type { CanvasStyling } from '../../canvas-style.js';
import { ScriptPreview } from './ScriptPreview.js';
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
 * `html`. Structural edits reuse source for unchanged, source-aligned sections
 * (see `../../editor-serialization.ts`). No Style Manager, Layers panel or block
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
 * **This component has zero knowledge of any host's embed/placeholder conventions.** `isProtectedElement`
 * is an optional predicate the caller supplies to turn specific elements (identified however the
 * caller likes) into atomic blocks: their content can never be edited, dropped into or styled, but a
 * click selects the element itself (never the block around it), and it can be deliberately moved,
 * copied or deleted. Runtime/native and author-opted blocks are always protected; the predicate
 * adds host-owned embed recognition.
 * `describeEmbedPlaceholder` is the same idea for a second, independent concern: recognizing an
 * unresolved embed marker and labeling it for `../../canvas-embed-placeholders.ts`'s explicit
 * placeholder card. See `@jini-ai/admin/react`'s `InteractiveHtmlEditor` for a worked example of both:
 * it composes this primitive with a predicate recognizing the host product's legacy `data-embed-type` convention
 * for the first, and a describer recognizing the current `data-embed-config` convention for the
 * second.
 *
 * ## Styling contract
 *
 * This component imports GrapesJS's own vendor stylesheet (`grapesjs/dist/css/grapes.min.css`),
 * because GrapesJS's canvas/RTE chrome does not render usably without it. This is not authored
 * product styling a host would want to override — it is a third-party editor's own required CSS, the
 * same category of dependency as shipping a `<video>` element would carry the browser's native
 * controls chrome. The host's own `.interactive-html-editor` wrapper class is still available for
 * layout (sizing, borders) it wants to apply.
 * The stock CSS import now lives in the GrapesJS adapter; a custom engine supplies its own styles.
 *
 * Styling the EDITED DOCUMENT is a separate concern, and the host's: `canvasStyling` supplies the
 * stylesheets and raw CSS the canvas document itself renders against, so `html` is edited looking
 * the way it will publish instead of against browser defaults. Neither half reaches `onChange` —
 * GrapesJS keeps `canvas.styles`/`canvas.frameStyle` out of its exported code, and
 * `useInteractiveHtmlEditor`'s `serializeEditorContent` builds its output from the component tree
 * and the `CssComposer`, neither of which these touch. Omit it to edit against browser defaults on
 * GrapesJS's white canvas, which is what every caller got before the option existed. See
 * `../../canvas-style.ts` for why supplying it also has to displace GrapesJS's own default canvas
 * background.
 *
 * `canvasStyling.contentWrapper` adds a third half to that same contract: the real DOM ancestor chain
 * (e.g. `<main><article class="post-detail wrap">`) the host's own page template wraps `html` in, so
 * the canvas centers/pads content the same way the published page does instead of full-bleed. Also
 * never reaches `onChange` — see `../../canvas-content-wrapper.ts`'s file header for why that is
 * guaranteed by WHEN it is applied (against the live canvas, after GrapesJS has already parsed
 * `html`), not by a strip-on-export step.
 */
export interface InteractiveHtmlEditorProps extends InteractiveEditorOptions {
  /** The document to load into the editor. Read once, at mount — see this file's header and
   *  `react/hooks/useInteractiveHtmlEditor.ts` for why. */
  html: string;
  /** Offer an isolated preview of inline page scripts alongside the editable source. Defaults on. */
  scriptPreview?: boolean;
  /** Fires with the editor's current serialized HTML on every content edit. Does not persist
   *  anything itself — the caller decides when/whether to save, same as an HTML source textarea's
   *  `onChange`. A host that saves or unmounts should `await ref.flush()` first, to sync an RTE
   *  session that is still open — see `InteractiveHtmlEditorHandle`. */
  onChange: (html: string) => void;
  className?: string;
  /** Identifies elements whose content must never be edited or dropped into inside the editor. Each
   *  one is selectable as a single block that can be deliberately moved, copied or deleted. Read once, at mount, same as `html`. Predicates that check attributes should use
   *  `hasAttributeOnAnyNodeShape` from `@jini-ai/core/primitives` rather than `el.hasAttribute`
   *  directly: it reads attributes on both live DOM elements and parser node shapes. Omit for runtime/native blocks only. */
  isProtectedElement?: (el: Element) => boolean;
  /** CSS to render the edited document against inside the editing canvas, so the operator sees
   *  roughly what the document publishes as rather than browser defaults. Read once, at mount, same
   *  as `html`. Never part of `onChange`'s output — see this file's "Styling contract" section. */
  canvasStyling?: CanvasStyling;
  /** Identifies elements that are unresolved embed markers, so the canvas can decorate each one with
   *  an explicit placeholder card instead of leaving it an empty, unlabeled element (or whatever
   *  fallback content it authored) — see `../../canvas-embed-placeholders.ts`'s own file header for
   *  the export-safety argument. Read once, at mount, same as `isProtectedElement`. Returning
   *  `undefined` for an element means "not a marker this host owns" — left completely untouched.
   *  Omit for runtime/native cards only. This component has the same zero knowledge
   *  of any host's marker convention that `isProtectedElement` documents above. */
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

export const InteractiveHtmlEditor = forwardRef<InteractiveHtmlEditorHandle, InteractiveHtmlEditorProps & { dependencies: HtmlEditorDependencies; useInteractiveHtmlEditorHook?: typeof useInteractiveHtmlEditor }>(
  function InteractiveHtmlEditor(
    { html, onChange, dependencies, className, scriptPreview = true, isProtectedElement, canvasStyling, describeEmbedPlaceholder, onRequestEditHtml, translate, onSerializationError, report, useInteractiveHtmlEditorHook = useInteractiveHtmlEditor },
    ref,
  ) {
    const { containerRef, flush, sourceError } = useInteractiveHtmlEditorHook(
      { html, onChange, dependencies },
      { isProtectedElement, canvasStyling, describeEmbedPlaceholder, onRequestEditHtml, translate, onSerializationError, report },
    );
    useImperativeHandle(ref, () => ({ flush }), [flush]);
    const wrapperClassName = className ? `interactive-html-editor ${className}` : 'interactive-html-editor';
    const canvas = <div ref={containerRef} className={wrapperClassName} style={GJS_STYLE_VARS}>{sourceError && <p role="alert">{sourceError}</p>}</div>;
    // Eligibility is based on the mounted source so deleting its last script leaves Stop available.
    const [hasScripts] = useState(() => /<script(?:\s|>)/i.test(html));
    const canPreview = scriptPreview && !sourceError && hasScripts;
    // The preview is a sibling with its own document. Its runtime DOM is never an editor input.
    return <>{canvas}{canPreview && <ScriptPreview html={html} flush={flush} translate={translate} />}</>;
  },
);

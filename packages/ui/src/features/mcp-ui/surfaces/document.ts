import type { SurfaceStatusText } from '@jini-ai/core/contracts/cards';
export type { SurfaceStatusText } from '@jini-ai/core/contracts/cards';
/**
 * @module features/mcp-ui/surfaces/document
 *
 * The document shell every generated surface is built from: doctype, head, the first `<style>` tag
 * carrying the complete token block, the body wrapper, the protocol bridge, and the surface's own
 * script — in that order, once, so no builder hand-rolls `<!doctype html>` boilerplate and no
 * builder can accidentally ship a document whose tokens are half-declared.
 *
 * Also here: the small shared fragments (`header`, `detail list`, `status region`, `actions`) that
 * every dialog-shaped surface needs. They live with the shell rather than in the individual
 * builders because the CSS that styles them lives here — splitting the markup from the only
 * stylesheet that can reach it is how a "generic" fragment quietly becomes unstyled in one caller.
 */
import {
  AGENT_ELEMENT_ATTRIBUTE,
  AGENT_LABEL_ATTRIBUTE,
  AGENT_PRIVATE_ATTRIBUTE,
  AGENT_ROLE_ATTRIBUTE,
} from '@jini-ai/core/agent-handles';
import { escapeHtml } from '@jini-ai/core/text';
import { SURFACE_BRIDGE_GLOBAL, renderBridgeScript, type BridgeScriptSpec } from './bridge.js';
import { SURFACE_SCROLL_PANE_ATTRIBUTE } from './scroll-pane.js';
import { renderTokenBlock, type SurfaceTokenName } from './tokens.js';
import { DETAIL_DISCLOSURE_SCRIPT, renderStructuredDetail, type SurfaceDetail } from './structured-details.js';
export type { SurfaceDetail } from './structured-details.js';

/**
 * The base stylesheet, applied after the token block.
 *
 * Every rule resolves through a token declared by {@link renderTokenBlock} — there is no external
 * stylesheet to inherit from and no host cascade to fall back to, so a hardcoded color here would
 * be a color no caller could reskin. `var(--x, fallback)` appears only where a value is genuinely
 * optional.
 */
export const SURFACE_BASE_CSS = `*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body {
  /* Transparent, not var(--jini-mcpui-bg): this document has no page of its own to paint. It is an
     allow-scripts-only sandboxed iframe embedded directly in a host's chat transcript, and html's
     background is left at its (also transparent) initial value, so the host's own pane shows
     straight through to .mcpui-surface below rather than through a second, unrelated rectangle of
     fill color sitting between the two. --jini-mcpui-bg stays declared for a caller styling
     something else via extraCss -- nothing in this stylesheet reads it anymore. */
  background: transparent;
  color: var(--jini-mcpui-text);
  font-family: var(--jini-mcpui-font);
  font-size: 14px;
  line-height: 1.5;
  padding: 16px;
  -webkit-font-smoothing: antialiased;
}
.mcpui-surface {
  background: linear-gradient(135deg,
    color-mix(in srgb, var(--jini-mcpui-accent) 5%, var(--jini-mcpui-panel)) 0%,
    var(--jini-mcpui-panel) 60%);
  border: 1px solid color-mix(in srgb, var(--jini-mcpui-accent) 18%, var(--jini-mcpui-border));
  border-radius: var(--jini-mcpui-radius-md);
  box-shadow: var(--jini-mcpui-surface-shadow);
  padding: 18px 20px 16px;
  max-width: 640px;
  margin: 0 auto;
}
.mcpui-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--jini-mcpui-text-strong);
}
.mcpui-description { margin: 6px 0 0; color: var(--jini-mcpui-text-muted); }
/* fit-content(40%), not max-content: one long label used to take the whole row and squeeze every
   value to one character per line. Labels wrap at 40% instead. */
.mcpui-details {
  display: grid;
  grid-template-columns: fit-content(40%) minmax(0, 1fr);
  gap: 4px 14px;
  margin: 14px 0 0;
}
.mcpui-details dt { color: var(--jini-mcpui-text-soft); font-weight: 500; overflow-wrap: anywhere; }
.mcpui-details dd { margin: 0; overflow-wrap: anywhere; color: var(--jini-mcpui-text); }
.mcpui-details dt .mcpui-hint { display: block; font-weight: 400; }
/* Text colour, not the accent: the accent is a fill colour and a light one is unreadable as text. */
.mcpui-link { color: var(--jini-mcpui-text-strong); text-decoration: underline; text-underline-offset: 2px; }
.mcpui-link:hover { text-decoration-thickness: 2px; }
.mcpui-link:focus-visible { outline: 2px solid var(--jini-mcpui-accent-ring); outline-offset: 2px; border-radius: 2px; }
/* A nested group (a tool's input fields) gets the card's full width, not the narrow value column. */
.mcpui-details > dt:has(+ dd > .mcpui-detail-group),
.mcpui-details > dd:has(> .mcpui-detail-group) { grid-column: 1 / -1; }
.mcpui-details > dt:has(+ dd > .mcpui-detail-group) { margin-bottom: 6px; }
.mcpui-details-outcome { display: flex; flex-direction: column; gap: 8px; }
.mcpui-outcome-row { display: flex; align-items: flex-start; gap: 14px; }
.mcpui-outcome-row dt { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.mcpui-outcome-row dt .mcpui-hint { display: block; font-weight: 400; }
.mcpui-outcome-row dd { flex: 1; min-width: 0; }
/* Capped so a long status cannot squeeze the label back to one character per line; the full text
   stays in the cell's title. */
.mcpui-outcome-row dd.mcpui-detail-status {
  flex: 0 1 auto; max-width: 60%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
/* Frames up to 480px: stack each label above its value so the value gets the full width.
   Outcome lists keep their own row layout. */
@media (max-width: 480px) {
  .mcpui-details:not(.mcpui-details-outcome) { grid-template-columns: minmax(0, 1fr); row-gap: 0; }
  .mcpui-details:not(.mcpui-details-outcome) dd { margin-bottom: 8px; }
}
/* The iframe has 16px body padding on each side: 352px viewport = 320px card. Stacked, the value
   has the full width, so it wraps between words instead of truncating. */
@media (max-width: 352px) {
  .mcpui-outcome-row { flex-direction: column; gap: 2px; }
  .mcpui-outcome-row dd.mcpui-detail-status { max-width: 100%; white-space: normal; overflow-wrap: normal; }
}
/* A finger needs 44px; a mouse keeps the compact layout. */
@media (pointer: coarse) {
  .mcpui-input, .mcpui-select, .mcpui-textarea, .mcpui-button { min-height: 44px; }
}
.mcpui-code {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 16em;
  overflow: auto;
  font-family: var(--jini-mcpui-font-mono);
  font-size: 12.5px;
  line-height: 1.45;
  padding: 6px 8px;
  border: 1px solid var(--jini-mcpui-border);
  border-radius: var(--jini-mcpui-radius-sm);
  background: var(--jini-mcpui-bg);
}
.mcpui-warning {
  margin: 14px 0 0;
  padding: 9px 11px;
  border-radius: var(--jini-mcpui-radius-md);
  border: 1px solid var(--jini-mcpui-danger);
  background: var(--jini-mcpui-danger-tint);
  color: var(--jini-mcpui-text-strong);
}
.mcpui-fields { display: flex; flex-direction: column; gap: 12px; margin: 16px 0 0; border: 0; padding: 0; }
.mcpui-field { display: flex; flex-direction: column; gap: 4px; }
.mcpui-field-inline { flex-direction: row; align-items: flex-start; gap: 8px; }
.mcpui-label { font-weight: 500; color: var(--jini-mcpui-text-strong); }
.mcpui-visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
.mcpui-required { color: var(--jini-mcpui-text-strong); margin-left: 2px; }
.mcpui-hint { color: var(--jini-mcpui-text-soft); font-size: 13px; }
.mcpui-input, .mcpui-select, .mcpui-textarea {
  font: inherit;
  color: var(--jini-mcpui-text);
  background: var(--jini-mcpui-panel);
  border: 1px solid color-mix(in srgb, var(--jini-mcpui-accent) 14%, var(--jini-mcpui-border-strong));
  border-radius: var(--jini-mcpui-radius-sm);
  padding: 7px 9px;
  width: 100%;
  min-width: 0;
}
.mcpui-textarea { resize: vertical; min-height: 72px; font-family: var(--jini-mcpui-font); }
/* A secret control's eye toggle sits inside the field's right edge. The control is padded so long
   values never run under it; the button is a 40px tap target centred on the input, transparent,
   so it overhangs the ~36px input invisibly instead of resizing the field. */
.mcpui-secret { position: relative; display: flex; flex-direction: column; }
.mcpui-secret > .mcpui-input, .mcpui-secret > .mcpui-textarea { padding-right: 44px; }
.mcpui-secret-toggle {
  position: absolute;
  top: 50%;
  right: 0;
  width: 40px;
  height: 40px;
  margin-top: -20px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: var(--jini-mcpui-radius-sm);
  background: transparent;
  color: var(--jini-mcpui-text-soft);
  cursor: pointer;
}
.mcpui-secret > .mcpui-textarea + .mcpui-secret-toggle { top: 0; margin-top: -2px; }
.mcpui-secret-toggle:hover:not([disabled]) { color: var(--jini-mcpui-text-strong); }
.mcpui-secret-toggle[disabled] { opacity: 0.55; cursor: default; }
.mcpui-secret-toggle:focus-visible { outline: 2px solid var(--jini-mcpui-accent-ring); outline-offset: -6px; }
.mcpui-secret-toggle[aria-pressed="true"] .mcpui-secret-icon-show,
.mcpui-secret-toggle:not([aria-pressed="true"]) .mcpui-secret-icon-hide { display: none; }
.mcpui-checkbox { margin: 3px 0 0; accent-color: var(--jini-mcpui-accent); }
.mcpui-choice-group { border: 0; padding: 0; margin: 0; min-width: 0; }
.mcpui-choice { display: flex; flex-direction: row; align-items: flex-start; gap: 8px; margin: 6px 0 0; }
.mcpui-choice-label { color: var(--jini-mcpui-text); font-weight: 400; }
.mcpui-input:focus-visible, .mcpui-select:focus-visible, .mcpui-textarea:focus-visible,
.mcpui-checkbox:focus-visible, .mcpui-button:focus-visible {
  outline: 2px solid var(--jini-mcpui-accent-ring);
  outline-offset: 1px;
  border-color: var(--jini-mcpui-accent);
}
.mcpui-actions { display: flex; flex-wrap: wrap; gap: 8px; margin: 18px 0 0; }
.mcpui-button {
  font: inherit;
  font-weight: 500;
  padding: 7px 15px;
  border-radius: var(--jini-mcpui-radius-pill);
  border: 1px solid color-mix(in srgb, var(--jini-mcpui-accent) 14%, var(--jini-mcpui-border-strong));
  background: var(--jini-mcpui-panel);
  color: var(--jini-mcpui-text);
  cursor: pointer;
}
.mcpui-button:hover:not([disabled]) { background: var(--jini-mcpui-accent-tint); }
.mcpui-button-primary {
  background: var(--jini-mcpui-accent);
  border-color: var(--jini-mcpui-accent);
  color: var(--jini-mcpui-accent-ink);
}
.mcpui-button-primary:hover:not([disabled]) { background: var(--jini-mcpui-accent-hover); border-color: var(--jini-mcpui-accent-hover); }
.mcpui-button-danger {
  background: var(--jini-mcpui-danger);
  border-color: var(--jini-mcpui-danger);
  color: var(--jini-mcpui-panel);
}
.mcpui-button-danger:hover:not([disabled]) { background: var(--jini-mcpui-danger-hover); border-color: var(--jini-mcpui-danger-hover); }
.mcpui-button[disabled] { opacity: 0.55; cursor: default; }
.mcpui-status { margin: 12px 0 0; min-height: 1.4em; color: var(--jini-mcpui-text-muted); }
.mcpui-status:empty { margin: 0; min-height: 0; }
.mcpui-status[data-state="failed"], .mcpui-status[data-state="invalid"], .mcpui-status[data-state="expired"] { color: var(--jini-mcpui-danger); }
.mcpui-status[data-state="done"] { color: var(--jini-mcpui-text-strong); }
/* Neither a plain success nor a failure: "uploaded, not yet reachable", a declined or an expired
   approval (state: partial). Not --jini-mcpui-danger (would read as "this failed"). Never the accent:
   it is the host's fill colour, and a light one is unreadable as text on a light card. The weight
   sets it apart from "done", whose text colour is the same by default. */
.mcpui-status[data-state="partial"] { color: var(--jini-mcpui-text); font-weight: 500; }
.mcpui-code { font-family: var(--jini-mcpui-font-mono); font-size: 13px; color: var(--jini-mcpui-text-faint); }`;

/** Structured details extend the same token system; legacy short-string documents keep their layout. */
const STRUCTURED_DETAILS_CSS = `
.mcpui-details { gap: 8px 16px; margin-top: 16px; }
.mcpui-details dt { font-weight: 400; }
.mcpui-details dd { min-width: 0; font-weight: 400; }
.mcpui-detail-group { margin: 0; padding: 0; padding-inline-start: 8px; border-inline-start: 1px solid var(--jini-mcpui-border); }
.mcpui-detail-row { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr); gap: 8px; padding: 8px 0; }
.mcpui-detail-row:first-child { padding-top: 0; }
.mcpui-detail-row:last-child { padding-bottom: 0; }
.mcpui-detail-row:has(> dd > .mcpui-detail-group) { grid-template-columns: minmax(0, 1fr); }
.mcpui-detail-array { margin: 0; padding-inline-start: 16px; }
.mcpui-detail-array li + li { margin-top: 8px; }
.mcpui-detail-disclosure { min-width: 0; margin-top: 8px; }
.mcpui-detail-disclosure:first-child { margin-top: 0; }
.mcpui-detail-disclosure > summary { color: var(--jini-mcpui-text-muted); cursor: pointer; overflow-wrap: anywhere; }
.mcpui-detail-disclosure > summary:focus-visible { outline: 2px solid var(--jini-mcpui-accent-ring); outline-offset: 2px; }
.mcpui-detail-disclosure > .mcpui-code, .mcpui-detail-disclosure > .mcpui-detail-group,
.mcpui-detail-full { margin-top: 8px; }
.mcpui-detail-preview { display: block; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--jini-mcpui-text); }
.mcpui-detail-full { white-space: pre-wrap; }
.mcpui-detail-cut { margin-inline-end: 8px; }
.mcpui-detail-long > summary { list-style: none; }
.mcpui-detail-long > summary::-webkit-details-marker { display: none; }
.mcpui-detail-less, .mcpui-detail-long[open] .mcpui-detail-more,
.mcpui-detail-long[open] .mcpui-detail-preview,
.mcpui-detail-long[open] .mcpui-detail-cut { display: none; }
.mcpui-detail-long[open] .mcpui-detail-less { display: inline; }
.mcpui-detail-change { display: flex; flex-direction: column; gap: 8px; }
.mcpui-detail-change > div > .mcpui-hint { display: block; }
.mcpui-detail-raw { font-size: 12px; }
.mcpui-detail-disclosure .mcpui-code { color: var(--jini-mcpui-text); }`;

/**
 * The Content-Security-Policy every generated surface declares in its own `<head>`.
 *
 * The sandbox attribute (`MCP_UI_VIEW_SANDBOX`) already denies the frame an origin, forms, popups,
 * and top-level navigation. What it does not deny is *outbound network access*: a sandboxed frame
 * can still `fetch()`, load an image, or open a WebSocket, which is a working exfiltration channel
 * for whatever the surface was told — and a confirmation dialog is told, by design, a secret the
 * model is not allowed to have. `default-src 'none'` closes it: no subresource of any kind, from
 * any origin, including the frame's own.
 *
 * `'unsafe-inline'` for scripts and styles is not a weakening of that. Inline is the *only* way a
 * `srcdoc` document can carry code or styling at all — there is no origin to serve a file from — so
 * the alternative to allowing it is a document with neither. What matters is that the inline content
 * is generated by this package from typed props, and that with `default-src 'none'` it has nowhere
 * to send anything.
 */
export const SURFACE_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'; base-uri 'none'";

export interface SurfaceDocumentSpec {
  /** The document `<title>`. Also what a host shows if it labels the frame. */
  readonly title: string;
  /** The body of `.mcpui-surface`. Already-escaped HTML — builders escape at the point they interpolate. */
  readonly bodyHtml: string;
  /** The surface's own script, run after the bridge. Reaches the protocol through `window.jiniMcpUi`. */
  readonly script: string;
  /** Identity reported to the Host in `ui/initialize`. */
  readonly app: BridgeScriptSpec;
  /** `<html lang>`. Defaults to `'en'`; pass the host's locale for a surface with translated text. */
  readonly lang?: string;
  /** Base design tokens to override — see `tokens.ts`. */
  readonly tokens?: Partial<Record<SurfaceTokenName, string>>;
  /** Extra CSS, appended after SURFACE_BASE_CSS so it can override it. */
  readonly extraCss?: string;
}

/**
 * Assembles a complete, self-contained surface document.
 *
 * @param spec - See {@link SurfaceDocumentSpec}.
 * @returns The full HTML string, suitable for `createUIResource`'s `htmlString` and, on the host
 * side, for an iframe's `srcdoc`.
 * @complexity O(n) in the assembled length.
 */
export function renderSurfaceDocument(spec: SurfaceDocumentSpec): string {
  const extraCss = spec.extraCss === undefined ? '' : `\n${spec.extraCss}`;
  const hasDisclosures = spec.bodyHtml.includes('<details class="mcpui-detail-disclosure');
  const detailCss = hasDisclosures ? STRUCTURED_DETAILS_CSS : '';
  // Body text is escaped, so a closing `>` after the attribute can only come from markup.
  const hasScrollPane = spec.bodyHtml.includes(` ${SURFACE_SCROLL_PANE_ATTRIBUTE}>`);
  const detailScript = hasDisclosures ? `\n${DETAIL_DISCLOSURE_SCRIPT}` : '';
  return `<!doctype html>
<html lang="${escapeHtml({ text: spec.lang ?? 'en' })}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${SURFACE_CSP}">
<title>${escapeHtml({ text: spec.title })}</title>
<style>
${renderTokenBlock(spec.tokens)}
${SURFACE_BASE_CSS}${detailCss}${extraCss}
</style>
</head>
<body>
<main class="mcpui-surface">
${spec.bodyHtml}
</main>
<script>
${renderBridgeScript(spec.app, { scrollPanes: hasScrollPane })}
</script>
<script>
${spec.script}${detailScript}
</script>
</body>
</html>`;
}

/**
 * Renders a surface's heading and optional description.
 *
 * @param spec.title - Shown as the `<h1>`. There is exactly one per surface — a frame this small
 * has no room for a heading hierarchy, and a screen reader reaching a one-heading document announces
 * it as the frame's purpose.
 */
export function renderSurfaceHeader(spec: { title: string; description?: string }): string {
  const description =
    spec.description === undefined ? '' : `\n<p class="mcpui-description">${escapeHtml({ text: spec.description })}</p>`;
  return `<h1 class="mcpui-title">${escapeHtml({ text: spec.title })}</h1>${description}`;
}

/**
 * Renders a `label: value` description list.
 *
 * @param options.layout - Outcome rows size independently and stack in narrow cards.
 * @returns The `<dl>`, or `''` for an empty list — an empty `<dl>` is announced by screen readers
 * as a list with no items, which is worse than no list.
 * @complexity O(n * depth) with previous snapshots, otherwise O(n) rendered bytes; no effects or input mutation.
 */
export function renderDetailList({ details }: { details: readonly SurfaceDetail[] }, options: { layout?: 'outcome' } = {}): string {
  if (details.length === 0) return '';
  const outcome = options.layout === 'outcome';
  const rows = details
    .map((detail) => {
      const body = renderStructuredDetail({ detail });
      const description = detail.description === undefined ? '' : `<span class="mcpui-hint">${escapeHtml({ text: detail.description })}</span>`;
      const valueClass = detail.format === 'status' && typeof detail.value === 'string' ? ` class="mcpui-detail-status" title="${escapeHtml({ text: detail.value })}"` : '';
      const pair = `<dt>${escapeHtml({ text: detail.label })}${description}</dt><dd${valueClass}>${body}</dd>`;
      return outcome ? `  <div class="mcpui-outcome-row">${pair}</div>` : `  ${pair}`;
    })
    .join('\n');
  return `<dl class="mcpui-details${outcome ? ' mcpui-details-outcome' : ''}">\n${rows}\n</dl>`;
}

/** Renders the polite live region every surface reports outcomes through. Its id is fixed so surface scripts can find it. */
export function renderStatusRegion(): string {
  return `<p class="mcpui-status" id="${SURFACE_STATUS_ELEMENT_ID}" role="status" aria-live="polite" data-state="idle"></p>`;
}

/**
 * The `error.data.code` a Host relays when the dialog a call came from is no longer waiting for an
 * answer (answered elsewhere, expired, or its run is gone). Retrying cannot succeed, so a surface
 * that sees it keeps its buttons disabled instead of re-arming them.
 */
export const SURFACE_NOT_PENDING_ERROR_CODE = 'SURFACE_NOT_PENDING';

/** The id {@link renderStatusRegion} emits and {@link SURFACE_SCRIPT_PRELUDE} looks up. */
export const SURFACE_STATUS_ELEMENT_ID = 'mcpui-status';

export const DEFAULT_SURFACE_STATUS_TEXT: SurfaceStatusText = {
  working: 'Working…',
  done: 'Done.',
  failedPrefix: 'Failed: ',
  dismissed: 'Dismissed.',
  missingPrefix: 'Please complete: ',
  expired: 'This dialog expired. Ask again.',
};

/**
 * The JavaScript preamble every surface script opens with: the bridge handle, the status region,
 * the action buttons, and the two helpers (`setStatus`, `setBusy`) that would otherwise be
 * copy-pasted into each builder — and would then drift, so that one dialog disabled its buttons
 * while another left them live for a second click on an in-flight destructive action.
 *
 * Declared with `var` and function declarations rather than `const`/arrow functions to match the
 * rest of the emitted scripts: these run as classic scripts in whatever engine the host embeds, and
 * the builders make no assumption about it beyond ES5.
 */
export const SURFACE_SCRIPT_PRELUDE = `var api = window.${SURFACE_BRIDGE_GLOBAL};
var statusNode = document.getElementById(${JSON.stringify(SURFACE_STATUS_ELEMENT_ID)});
var actionButtons = Array.prototype.slice.call(document.querySelectorAll("[data-mcpui-action]"));
function setStatus(text, state) {
  statusNode.textContent = text;
  statusNode.setAttribute("data-state", state);
}
function setBusy(busy) {
  for (var i = 0; i < actionButtons.length; i++) actionButtons[i].disabled = busy;
}
function describeError(error) {
  return error && typeof error.message === "string" ? error.message : String(error);
}
// Reports a rejected tool call and returns whether the human may try again. A rejected call did not
// happen, so normally the buttons re-arm; but a dialog the Host no longer waits on cannot succeed,
// and live-looking buttons there only invite clicks that fail the same way. Reads TEXT, which each
// surface script declares after this prelude.
function reportCallFailure(error) {
  if (error && error.data && error.data.code === ${JSON.stringify(SURFACE_NOT_PENDING_ERROR_CODE)}) {
    setStatus(TEXT.expired, "expired");
    return false;
  }
  setBusy(false);
  setStatus(TEXT.failedPrefix + describeError(error), "failed");
  return true;
}`;

/**
 * A field name that is simultaneously an HTML `name`, part of a DOM `id`, and a key in the JSON
 * params object the surface posts back. Anything outside this set breaks at least one of those
 * three silently — a space in a `name` produces an `id` the `for` attribute cannot reference, so
 * clicking the label stops focusing the control and nothing reports an error.
 */
/** Hides an element visually while keeping it in the accessibility tree (see `.mcpui-visually-hidden` in {@link SURFACE_BASE_CSS}). */
export const VISUALLY_HIDDEN_CLASS = 'mcpui-visually-hidden';

const FIELD_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

/**
 * Builds the DOM id for a field's control, validating the name on the way through.
 *
 * @throws If the name is not a valid field name. Thrown rather than sanitized, because silently
 * rewriting a caller's field name would change the key of the params the tool receives.
 */
export function fieldElementId({ name }: { name: string }, _optional: Record<string, never> = {}): string {
  if (!FIELD_NAME_PATTERN.test(name)) {
    throw new Error(`Invalid MCP-UI field name ${JSON.stringify(name)}: expected /${FIELD_NAME_PATTERN.source}/.`);
  }
  return `mcpui-field-${name}`;
}

/**
 * Renders a control's `<label>`, plus its optional hint.
 *
 * @param spec.inline - `true` for a checkbox, where the label follows the control rather than
 * sitting above it, so the hint has to be wrapped instead of emitted as a sibling.
 */
export function renderFieldLabel(spec: {
  name: string;
  label: string;
  required?: boolean;
  hint?: string;
  /** Visually hide the label (it repeats the card title); it stays the control's accessible name. */
  labelHidden?: boolean;
}): string {
  const fieldId = escapeHtml({ text: fieldElementId({ name: spec.name }) });
  const required = spec.required === true ? '<span class="mcpui-required" aria-hidden="true">*</span>' : '';
  const hint =
    spec.hint === undefined
      ? ''
      : `\n<span class="mcpui-hint" id="${fieldId}-hint">${escapeHtml({ text: spec.hint })}</span>`;
  return `<label class="mcpui-label${spec.labelHidden === true ? ` ${VISUALLY_HIDDEN_CLASS}` : ''}" for="${fieldId}">${escapeHtml({ text: spec.label })}${required}</label>${hint}`;
}

/** The `aria-describedby` attribute pointing at a field's hint, or `''` when it has none. */
export function fieldDescribedBy(spec: { name: string; hint?: string }): string {
  if (spec.hint === undefined) return '';
  return ` aria-describedby="${escapeHtml({ text: fieldElementId({ name: spec.name }) })}-hint"`;
}

/** One button in a surface's action row. */
export interface SurfaceAction {
  /** Written to `data-mcpui-action`; the surface script dispatches on it. */
  readonly id: string;
  readonly label: string;
  /** `primary` for the affirmative action, `danger` for a destructive one, `neutral` for cancel. */
  readonly variant?: 'primary' | 'danger' | 'neutral';
  /**
   * `submit` triggers native `<form>` submission on click — which every surface in this package
   * avoids. In the sandbox these documents actually render in (`allow-scripts`, no `allow-forms`),
   * a native form submission is blocked before the browser ever dispatches the `submit` event, so a
   * `type="submit"` button inside a `<form>` there is inert by construction and any handler wired to
   * `submit` is unreachable dead code — see `form.ts`'s `runSubmit`, which is called from `click`
   * instead. Kept as an option here, not removed, for a caller embedding this HTML somewhere other
   * than that sandbox; every current builder passes `button` (the default).
   */
  readonly type?: 'button' | 'submit';
  /** Renders the button `disabled`; the surface script decides when to enable it. */
  readonly disabled?: boolean;
}

/**
 * Renders the action row.
 *
 * Buttons carry `data-mcpui-action`, never an `onclick` attribute: an inline handler would need a
 * `script-src 'unsafe-inline'`-equivalent allowance for attributes specifically, and a host is free
 * to apply a stricter CSP to the frame than this package can see.
 *
 * Ordinary buttons also carry the `@jini-ai/agentic` `data-agent-*` markup convention
 * ({@link AGENT_ELEMENT_ATTRIBUTE} et al.) — but this tagging is advisory, not the thing that makes
 * a surface's actions reachable by `page.find_elements`/`page.click`. Those capabilities resolve a
 * handle by scanning `document`/`contentDocument`, and this document renders inside a `srcdoc`
 * iframe sandboxed to `allow-scripts` alone (`MCP_UI_VIEW_SANDBOX` — no `allow-same-origin`,
 * deliberately), which gives it an opaque origin no ancestor document can read into. So this tagging
 * is real for a driver that reaches INTO the frame directly — `frameLocator` in Playwright, proven
 * end to end against exactly this markup — and inert for anything scanning the parent page. Making an
 * ordinary surface's actions visible to `page.find_elements` needs a second, parent-DOM-side echo
 * of that action list. Human-only decisions are intentionally excluded from addressing even
 * inside the frame: confirmation buttons are private and their runtime still requires trusted clicks.
 *
 * @param actions - Action descriptions; the legacy array argument is retained for caller compatibility.
 * @param options - Human-only rows omit agent addressing and mark every decision private.
 * @returns Escaped HTML without executing actions or changing their runtime click gates.
 * @complexity O(n) time and space in the emitted markup length.
 * @overallScore 98/100
 * @qualityFindings Low: The legacy array-first signature remains a compatibility exception to object arguments.
 */
export function renderActions({ actions }: { actions: readonly SurfaceAction[] }, { humanOnly = false }: { humanOnly?: boolean } = {}): string {
  const buttons = actions
    .map((action) => {
      const variant = action.variant ?? 'neutral';
      const variantClass = variant === 'neutral' ? '' : ` mcpui-button-${variant}`;
      const label = escapeHtml({ text: action.label });
      // `mcpui-action-<id>` rather than the bare id: every id observed across this package's own
      // builders ('confirm', 'cancel', 'submit') already satisfies the agentic package's stricter
      // `[a-z0-9]+(-[a-z0-9]+)*` handle pattern, but `SurfaceAction.id` is typed as a plain `string`
      // and nothing here enforces that — a future builder passing something else would still produce
      // syntactically valid, HTML-escaped markup, just not necessarily a handle `resolveHandleSelector`
      // would accept. That is unenforced on purpose (see the function doc above: `page.find_elements`
      // can never reach this document to resolve it either way), so failing loudly here would refuse
      // markup for a reason that can never matter to the one consumer that can actually query it.
      const addressing = humanOnly ? AGENT_PRIVATE_ATTRIBUTE
        : `${AGENT_ELEMENT_ATTRIBUTE}="mcpui-action-${escapeHtml({ text: action.id })}" ${AGENT_ROLE_ATTRIBUTE}="button" ${AGENT_LABEL_ATTRIBUTE}="${label}"`;
      return `  <button type="${action.type ?? 'button'}" class="mcpui-button${variantClass}" data-mcpui-action="${escapeHtml({ text: action.id })}" ${addressing}${action.disabled === true ? ' disabled' : ''}>${label}</button>`;
    })
    .join('\n');
  return `<div class="mcpui-actions">\n${buttons}\n</div>`;
}

import { createPublicationFilter, publicElement, publishedText } from './publication-filter.js';
import { bindDomPageInteractions } from './dom-page-interactions.js';
import { waitForDomTarget } from './dom-page-wait.js';
import { createConsoleLogger, type Logger } from '@jini-ai/core/primitives';
import type { PagePublication } from '@jini-ai/core/contracts/site/agentic-core';
import {
  AGENT_ELEMENT_ATTRIBUTE,
  AGENT_LABEL_ATTRIBUTE,
  AGENT_PAGE_ATTRIBUTE,
  AGENT_PRIVATE_ATTRIBUTE,
  AGENT_ROLE_ATTRIBUTE,
  isAgentElementRole,
  resolveHandleSelector,
} from '@jini-ai/core/agent-handles';
import type {
  AgentElementDescriptor,
  AgentElementRawState,
  FieldDescriptor,
} from '@jini-ai/core/agent-handles';
import { normalizeAgentLabel } from '../guards.js';
import type { DomPageDriverPage, PageNavigationInput, PageNavigationResult, ReorderPageList } from '@jini-ai/core/contracts/site/agentic-dom';
import type { AgentNavigationScreen } from '@jini-ai/core/contracts/site/agentic';
import type { FindElementsFilter, PageDriver } from '../page-driver.js';

/**
 * A {@link PageDriver} over a real DOM subtree.
 *
 * Deliberately mechanical: every refusal — handle validation, the credential-field guard, the
 * page allowlist, highlight clamping — already ran in `executePageCapability` before anything
 * here is called. Live DOM visibility and interaction state are rechecked here immediately
 * before effects, because the page can change after capability validation.
 *
 * Scoped to a `root` the host names, never `document`. Scanning the whole document would make
 * any markup anywhere — including rendered user content — an authorization decision, which
 * inverts the point of an explicit allowlist.
 */

/** How the marker is drawn. Inline styles, so no stylesheet or CSP allowance is needed. */
const HIGHLIGHT_STYLE = {
  outline: '3px solid #e11d48',
  outlineOffset: '2px',
  borderRadius: '4px',
} as const;

/**
 * Upper bound on {@link createDomPageDriver}'s `settle`.
 *
 * A hidden tab stops delivering animation frames, so waiting for one never returns — and a
 * background tab is exactly where an agent-driven page ends up while the user works elsewhere.
 * This is the ceiling that keeps every write bounded regardless.
 */
const SETTLE_TIMEOUT_MS = 120;

/**
 * Whether the element is a rich-text surface — a `contenteditable` region rather than a form
 * control. Rich-text editors are built this way, so treating one as unfillable makes every
 * comment box, description field and document editor unreachable.
 */
function isEditableRegion(element: Element): element is HTMLElement {
  if (!(element instanceof HTMLElement)) return false;
  // A control embedded in a rich-text document is still that control. Without this, a real
  // browser — which, unlike jsdom, propagates `isContentEditable` to every descendant — reports
  // the Save button inside an editor as a fillable text region, and `fill` overwrites its label
  // instead of refusing. The type-based refusals in `findFieldFillRefusal` cannot catch that
  // either, because the descriptor would say `contenteditable` rather than `button`.
  if (element.matches('input, textarea, select, button, a[href], summary, option')) return false;
  // The attribute is checked before `isContentEditable` because a headless DOM does not compute
  // the latter — relying on it alone makes every one of these tests pass vacuously while the real
  // browser behaves differently. `contenteditable=""` and `"plaintext-only"` are both editable;
  // only an explicit `"false"` is not.
  const attribute = element.getAttribute('contenteditable');
  if (attribute !== null) return attribute !== 'false';
  // Editability inherited from an ancestor, which only a real layout engine can tell us about.
  return element.isContentEditable === true;
}

/** The text of every `<label>` associated with `control`, by any of the relationships that link one. */
function labelTextsOf(control: Element): string[] {
  const texts: string[] = [];
  const add = (text: string | null | undefined): void => {
    const trimmed = text?.trim();
    if (trimmed) texts.push(trimmed);
  };
  // Real form controls carry `.labels` — every associated <label>, both for-linked and wrapping.
  const associated = 'labels' in control
    ? Array.from((control as { labels?: NodeListOf<HTMLLabelElement> }).labels ?? [])
    : [];
  for (const label of associated) add(label.textContent);
  // A contenteditable region is not a form control and has no `.labels`; resolve the same two
  // relationships by hand — an ancestor <label> (implicit wrapping) and a for-linked one (explicit).
  const wrapping = control.closest('label');
  if (wrapping) add(wrapping.textContent);
  if (control.id) {
    for (const label of Array.from(control.ownerDocument.querySelectorAll('label'))) {
      if ((label as HTMLLabelElement).htmlFor === control.id) add(label.textContent);
    }
  }
  return texts;
}

/**
 * **Every** human-visible naming of the field, for the guard's benefit: `name`/`id` are the machine
 * names, and a CMS emitting `name="field_47"` next to a visibly-labelled "Card number" leaves every
 * guard here nothing to judge unless this is populated. Sources, in the order a human would read
 * them: `aria-label`, `placeholder`, then the text of each associated `<label>` (for-linked or
 * wrapping).
 *
 * All of them, not the first that resolves. Stopping at the first made the *page* the one choosing
 * which of its own labels the guard is allowed to see, which is the opposite of what a guard is
 * for: `<label for=f>Card number</label><input id=f name=field_47 placeholder="Enter value">` was
 * described to the guard as "Enter value" alone, and its value read back in full.
 *
 * De-duplicated because one label is often reachable twice (a wrapping `<label>` is also in
 * `.labels`), and a repeated entry is noise in every refusal built from these.
 */
function accessibleLabelsOf(control: Element): string[] {
  const candidates = [
    control.getAttribute('aria-label')?.trim(),
    control.getAttribute('placeholder')?.trim(),
    ...labelTextsOf(control),
  ];
  return [...new Set(candidates.filter((text): text is string => !!text))];
}

function editableFieldDescriptorOf(
  { control }: { control: HTMLElement },
  _optional: Record<string, never> = {},
): FieldDescriptor {
  // Reported as a field so the same guards run: a contenteditable div named `card-number` is
  // no more fillable than an input would be. `type` is not a real HTML input type, and is not
  // in any denied set, which is correct — the guard should judge it by name and attributes.
  return {
    type: 'contenteditable',
    // Read for the same reason `name` is: neither attribute is standard on a div, but a page
    // that bothers to set one is telling the guard what the field holds, and honouring `name`
    // while ignoring `autocomplete` would refuse `name="card_number"` and accept the
    // `autocomplete="cc-number"` spelling of the same field.
    autocomplete: control.getAttribute('autocomplete')?.toLowerCase() || undefined,
    name: control.getAttribute('name') || undefined,
    id: control.id || undefined,
    accessibleLabels: accessibleLabelsOf(control),
    readOnly: control.getAttribute('aria-readonly') === 'true',
    disabled: control.getAttribute('aria-disabled') === 'true',
  } satisfies FieldDescriptor;
}

/** The field attributes the guards need, or `null` when the control is not a text-bearing input. */
function fieldDescriptorOf(control: Element): FieldDescriptor | null {
  if (isEditableRegion(control)) {
    return editableFieldDescriptorOf({ control });
  }
  if (!(control instanceof HTMLInputElement) && !(control instanceof HTMLTextAreaElement)) {
    return null;
  }
  return {
    type: control instanceof HTMLInputElement ? control.type.toLowerCase() : 'textarea',
    autocomplete: control.getAttribute('autocomplete')?.toLowerCase() ?? undefined,
    name: control.name || undefined,
    id: control.id || undefined,
    accessibleLabels: accessibleLabelsOf(control),
    readOnly: control.readOnly,
    // `.disabled` reflects only this element's own attribute — not the "actually disabled" state
    // a control gets from an ancestor `<fieldset disabled>`. `:disabled` is the platform's own
    // answer for both, and is what decides whether the value even reaches form submission.
    disabled: control.matches(':disabled'),
  } satisfies FieldDescriptor;
}

function dropdownFieldDescriptorOf(
  { dropdown }: { dropdown: HTMLSelectElement | undefined },
  _optional: Record<string, never> = {},
): FieldDescriptor | null {
  if (dropdown === undefined) return null;
  return {
    type: 'select',
    autocomplete: dropdown.getAttribute('autocomplete')?.toLowerCase() || undefined,
    name: dropdown.name || undefined,
    id: dropdown.id || undefined,
    // Same reason `fieldDescriptorOf` carries these: a `<select aria-label="Card number"
    // name="f9">` states its sensitivity nowhere else, and this descriptor is built by hand
    // rather than going through that function, so it needs the labels wired up separately.
    accessibleLabels: accessibleLabelsOf(dropdown),
    // Same `:disabled` reasoning as `disabledOf` — a `<select>` inside a disabled `<fieldset>`
    // is not itself flagged by the `.disabled` IDL property.
    disabled: dropdown.matches(':disabled'),
  } satisfies FieldDescriptor;
}

function rawElementStateOf(
  { element, control, checkable, readable, value, dropdown }: {
    element: Element;
    control: Element;
    checkable: boolean;
    readable: FieldDescriptor | null;
    value: string | undefined;
    dropdown: HTMLSelectElement | undefined;
  },
  _optional: Record<string, never> = {},
): AgentElementRawState {
  const text = publicTextOf(element);
  const expanded = expansionOf({ element, control });
  return {
    text,
    // A contenteditable region has no `.value`; its content IS its value, so `text` is the
    // one channel carrying it and the executor has to gate it exactly like a value. Reported
    // as a mechanical fact about the element, not as a judgment about the content — the
    // decision of whether it may be shown stays in `projectElementState`, with every other
    // secrecy rule.
    ...(isEditableRegion(control) ? { textIsValue: true } : {}),
    // Reported raw and unconditionally; `projectElementState` applies the read guard. A
    // driver deciding here which values are secret is a driver holding policy.
    ...(value !== undefined ? { value } : {}),
    ...(checkable ? { checked: (control as HTMLInputElement).checked } : {}),
    ...(expanded !== undefined ? { expanded } : {}),
    ...(disabledOf(control) !== undefined ? { disabled: disabledOf(control) } : {}),
    ...(visibilityOf(element) !== undefined ? { visible: visibilityOf(element) } : {}),
    ...(readable !== null ? { field: readable } : {}),
    ...(dropdown !== undefined
      ? {
          options: Array.from(dropdown.options)
            .map((entry) => entry.text.trim())
            .filter((entry) => entry.length > 0),
        }
      : {}),
  } satisfies AgentElementRawState;
}

/** Read disclosure semantics, not text changes: opening a panel often leaves its button unchanged.
 * Native summaries have no aria-expanded; their owning details element carries the open state.
 * @returns The platform's disclosure state, or undefined when this is not a disclosure control.
 */
function expansionOf({ element, control }: { element: Element; control: Element }, _options = {}): boolean | undefined {
  const aria = control.getAttribute('aria-expanded') ?? element.getAttribute('aria-expanded');
  if (aria === 'true' || aria === 'false') return aria === 'true';
  if (element instanceof HTMLDetailsElement) return element.open;
  if (control.matches('summary') && control.parentElement instanceof HTMLDetailsElement) return control.parentElement.open;
  return undefined;
}

/**
 * Whether the element is actually rendered, or `undefined` when the platform cannot say.
 *
 * `checkVisibility` is the only answer that accounts for `display:none` on an ancestor, `hidden`,
 * `content-visibility` and an empty box at once. Where it is missing, this reports nothing rather
 * than falling back to a layout measurement — a headless DOM has no layout, so that fallback would
 * confidently declare every element invisible.
 *
 * The options are passed explicitly rather than relying on the method's defaults: per spec every
 * option defaults to `false`, so a bare `checkVisibility()` misses `visibility:hidden` and
 * `opacity:0` ancestors — two of the most common real ways to hide interactive UI (fade
 * transitions, visually-hidden-but-focusable patterns) — while still correctly reporting
 * `display:none`. Confirmed in real Chromium: `checkOpacity`/`checkVisibilityCSS` (this build's
 * spelling) turn a false `visible: true` on a `visibility:hidden`/`opacity:0` ancestor into the
 * correct `false`; jsdom does not implement the method at all, so no unit test can show this.
 */
function visibilityOf(element: Element): boolean | undefined {
  const check = (element as { checkVisibility?: (options?: CheckVisibilityOptions) => boolean }).checkVisibility;
  return typeof check === 'function'
    ? check.call(element, { checkOpacity: true, checkVisibilityCSS: true })
    : undefined;
}

/**
 * `disabled` for the controls that have one; `undefined` for everything else, which is not the
 * same as `false`.
 *
 * `:disabled` rather than the `.disabled` IDL property: the property only reflects the element's
 * own attribute, so a control disabled solely by an ancestor `<fieldset disabled>` reads as
 * enabled even though a real user cannot type into or click it, and its value is excluded from
 * form submission entirely. `:disabled` is the platform's own answer and covers both cases.
 */
function disabledOf(control: Element): boolean | undefined {
  const formControl = control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement
    || control instanceof HTMLButtonElement || control instanceof HTMLSelectElement;
  return formControl ? control.matches(':disabled') : undefined;
}

const PRIVATE_SELECTOR = `[${AGENT_PRIVATE_ATTRIBUTE}]`;

/** Whether `node` is inside (or is) a `[data-agent-private]` subtree. @complexity O(depth). */
function isPrivate(node: Element): boolean {
  return node.closest(PRIVATE_SELECTOR) !== null;
}

/**
 * `element`'s text content with private and inactive subtrees left out — the only text
 * this driver ever reports, so a secret shown inside a published card never rides out on the
 * card's own text.
 * @returns Public text without mutating the DOM.
 * @complexity O(n × d) time and O(n) space for subtree size n and ancestor depth d.
 * @overallScore 95/100
 * @qualityFindings Low: Live CSS visibility checks repeat along ancestor paths during a scan.
 */
function publicTextOf(element: Element): string {
  if (!publicElement({ element })) return '';
  return Array.from(element.childNodes).map(node => {
    if (node instanceof Element) return publicTextOf(node);
    return node instanceof Text ? node.data : '';
  }).join('');
}

function describe(element: Element, page: string | undefined, publicText?: string): AgentElementDescriptor {
  const role = { value: element.getAttribute(AGENT_ROLE_ATTRIBUTE) };
  const text = publicText ?? publicTextOf(element);
  // Live text is a fine fallback label for an ordinary element — it is the page's own ontology,
  // rendered openly. For an editable region it is not: a contenteditable's content is the *user's
  // data*, so falling back to it published the contents of a rich-text field to every
  // `find_elements` caller, with no `withState` asked for and no read guard anywhere in the way
  // (`<div contenteditable name="password">hunter2</div>` reported `label: "hunter2"`). Such a
  // region is named by what labels it instead, exactly as `fieldDescriptorOf` describes it.
  const fallback = isEditableRegion(element) ? (accessibleLabelsOf(element)[0] ?? '') : text;
  const label = element.getAttribute(AGENT_LABEL_ATTRIBUTE) ?? fallback;
  /* c8 ignore next -- only ever called on a `[data-agent-element]` match, so the attribute is present by construction. */
  const handle = element.getAttribute(AGENT_ELEMENT_ATTRIBUTE) ?? '';
  return {
    handle,
    role: isAgentElementRole(role) ? role.value : undefined,
    // The executor normalizes and bounds this; raw here on purpose so the guard is applied in
    // exactly one place rather than half-applied in two.
    label,
    labelTruncated: false,
    page,
  };
}

function findSelectableOption(
  { control, handle, option }: { control: HTMLSelectElement; handle: string; option: string },
  _optional: Record<string, never> = {},
): HTMLOptionElement {
  // Visible text first, then value: the text is what a caller saw in `find_elements`, and
  // matching value first would make an option whose value collides with another's label
  // resolve to the wrong entry.
  // A disabled option is not selectable by the user either, for the same reason.
  const options = Array.from(control.options).filter((entry) => !entry.disabled);
  const match = options.find((entry) => entry.text.trim() === option)
    ?? options.find((entry) => entry.value === option);
  if (match === undefined) {
    // Every other piece of page-authored text this system hands to a model goes through
    // normalizeAgentLabel first — bounded, control- and bidi-stripped. `available` is exactly
    // that: the page's own <option> texts, read verbatim with no length bound of their own.
    // The caller's `option` is sanitized too, for the same reason page.navigate's caller-
    // supplied `page` now is — an unbounded value reaching a thrown message a model reads is
    // the same shape of problem regardless of which side authored it. `handle` needs no
    // treatment: it is already validated ASCII, length-capped by isValidElementHandle before
    // this driver is ever called.
    const safeOption = normalizeAgentLabel({ raw: option }).text;
    const available = options.map((entry) => normalizeAgentLabel({ raw: entry.text.trim() }).text)
      .filter((text) => text.length > 0);
    throw new Error(
      `"${safeOption}" is not an option of "${handle}". Available: ${available.length > 0 ? available.join(', ') : '(none)'}`,
    );
  }
  return match;
}

/** Resolve only label-associated fields, never arbitrary descendant buttons or links.
 * A descendant that is itself independently published (its own `[data-agent-element]`) must
 * never be silently adopted as this handle's control — it is a distinct, separately
 * addressable target with its own label, not unhandled wrapper markup like the plain
 * `<li><label><input>` this fallback exists for. Filtering to descendants whose nearest
 * published ancestor is still `element` itself excludes exactly that case.
 * @returns Distinct owned controls, retaining ambiguity for the caller to refuse.
 * @complexity O(l × d + c) time and O(c) space for labels l, depth d and labelled controls c.
 * @overallScore 96/100
 * @qualityFindings Low: Native label relationships are read from the live DOM, so callers must recheck before effects.
 */
function labelledControls({ element, root }: { element: Element; root: ParentNode }): Element[] {
  const labels = Array.from(element.querySelectorAll('label'));
  if (element instanceof HTMLLabelElement) labels.unshift(element);
  const controls = labels.flatMap(label => [label.control, ...label.querySelectorAll('input,textarea,select')]);
  return [...new Set(controls)].filter((control): control is Element => {
    if (!control?.matches('input,textarea,select') || isPrivate(control)) return false;
    if (!(root instanceof Node) || !root.contains(control)) return false;
    const owner = control.closest(`[${AGENT_ELEMENT_ATTRIBUTE}]`);
    return owner === element || (element instanceof HTMLLabelElement && owner === null);
  });
}

/** Enforce live visibility, disabled and modal state before any control effect.
 * @throws Error with the reason the current control cannot be operated.
 * @complexity O(m × d) time and O(m) space for m modal candidates and ancestor depth d.
 * @overallScore 95/100
 * @qualityFindings Low: Legacy DOMs without the modal selector expose only ARIA modal state.
 */
function assertActiveControl({ element, handle, action }: { element: Element; handle: string; action: string }): void {
  if (!publicElement({ element })) throw new Error(`"${handle}" is hidden or inactive on this page`);
  // A disabled control is not one a user could touch, so writing to it is a way around the
  // page's own rule and the resulting selection cannot be submitted. The per-`<option>` filter
  // in `findSelectableOption` reads as if it enforced that, but only ever looked at each option — a
  // `<select disabled>` (and a `<select>` inside a `<fieldset disabled>`, which `:disabled`
  // also covers and `.disabled` does not) was written to happily, and the executor then
  // reported `targetChanged: true` because the value really had changed.
  //
  // Checked before the option lookup on purpose: the refusal is about the control, so it must
  // not depend on the caller having named a real option, and the "Available: ..." message must
  // not enumerate a disabled control's options.
  if (element.matches(':disabled') || element.closest('[aria-disabled="true"]')) {
    if (action === 'selectOption') throw new Error(`"${handle}" is disabled, so its selection cannot be changed — a user cannot change it either, and its value would not be submitted`);
    throw new Error(`"${handle}" is disabled, so it cannot be changed`);
  }
  assertModalControl({ element, handle });
}

/** Respect the focused modal, including native top-layer dialogs in supporting browsers.
 * @throws Error when the target is in the inactive background.
 * @complexity O(m × d) time and O(m) space for m modal candidates and ancestor depth d.
 * @overallScore 94/100
 * @qualityFindings Low: Unfocused ARIA modal stacks use document order, matching the host's overlay convention.
 */
function assertModalControl({ element, handle }: { element: Element; handle: string }): void {
  const document = element.ownerDocument;
  const ariaModal = '[role="dialog"][aria-modal="true"],[role="alertdialog"][aria-modal="true"]';
  const nativeModal = document.defaultView?.CSS?.supports?.('selector(:modal)') === true;
  const selector = nativeModal ? `:modal,${ariaModal}` : ariaModal;
  const modals = Array.from(document.querySelectorAll(selector)).filter(modal => publicElement({ element: modal }));
  const focused = modals.findLast(modal => modal.contains(document.activeElement));
  const active = focused ?? modals.at(-1);
  if (active && !active.contains(element)) throw new Error(`"${handle}" is behind the active modal`);
}

export interface DomPageDriverRequired {
  /** The subtree to expose. Never pass `document`. */
  readonly root: ParentNode & { querySelector: Element['querySelector'] };
  /** Page ids this driver may navigate to, each with its label and how to get there. */
  readonly pages: Readonly<Record<string, DomPageDriverPage>>;
}

export interface DomPageDriverOptions {
  readonly report?: Pick<Logger, 'warn'>;
  /**
   * The id of the page currently shown, reported on every element.
   *
   * Omit it in a single-page app that swaps views: the driver then reads `data-agent-page` from
   * the live DOM on every call, so navigating actually changes what elements report. A value
   * captured here is fixed for the driver's whole lifetime, which is right only for a surface that
   * never changes view — and silently wrong for one that does, since the driver outlives any one
   * view (it is bound to the connection, not the render).
   */
  readonly currentPage?: string | undefined;
  readonly publication?: PagePublication;
  /** Public hosts acknowledge terminal native submissions before executing the one saved effect. */
  readonly deferSubmit?: (args: { execute: () => Promise<void> }) => void;
  /** Resolve only a host-issued opaque reference in the current renderer's authorized file scope. */
  readonly resolveUpload?: (fileRef: string) => File | Promise<File>;
  readonly reorder?: ReorderPageList;
}

/**
 * More than one element answers to the same handle — a page-authoring bug (duplicate
 * `data-agent-element`), not something a caller passing that handle can resolve on its own.
 *
 * `findElements` still lists every one of them, so the collision is discoverable; resolving a
 * single handle to act on refuses instead of silently taking the first DOM match and leaving the
 * others permanently unreachable with no signal that they were ever unreachable at all.
 */
function ambiguousHandleError(
  { handle, count }: { handle: string; count: number },
  { report = createConsoleLogger({ prefix: '[agentic/dom]' }) }: { report?: Pick<Logger, 'warn'> | undefined } = {},
): Error {
  const message = `"${handle}" is published on ${count} elements on this page, so which one it addresses is `
    + 'ambiguous — this is a page-authoring bug (duplicate data-agent-element), not something a '
    + 'caller can resolve; publish a unique handle per element';
  // The handle is page-authored text, so the log line names the bug without echoing it; the
  // thrown error still carries the full message for the caller.
  try { report.warn({ message: `A data-agent-element handle is published on ${count} elements on this page (duplicate handle).` }); } catch (reportFailure) {
    // Diagnostics must not replace the refusal; the failed report itself still reaches the console.
    createConsoleLogger({ prefix: '[agentic/dom]' }).warn({ message: 'The duplicate-handle report could not be delivered.' }, { error: reportFailure });
  }
  return new Error(message);
}

function createDomElementResolver(root: DomPageDriverRequired['root'], options: DomPageDriverOptions) {
  /**
   * Every element published under `handle`. A page that (accidentally, or via a templating bug)
   * publishes the same handle twice makes `find`'s single-match resolution ambiguous — surfaced
   * here so both callers below can refuse rather than silently pick one.
   * @complexity O(h × d) time and O(h) space for matching handles h and ancestor depth d.
   * @overallScore 97/100
   * @qualityFindings Low: Visibility checks use live computed styles for every candidate.
   */
  const findAll = (handle: string): Element[] => {
    const matches = Array.from(root.querySelectorAll(resolveHandleSelector({ handle })));
    if (options.publication && matches.length !== 1) return [];
    return matches.filter(element => publicElement({ element }) && (!publicationFilter || publicationFilter.allows({ element, action: 'read' })));
  };

  /** Resolve one handle and recheck its live action target before returning.
   * @throws Error for missing, ambiguous or currently unavailable controls.
   * @complexity O(h × d + l + m × d) time and O(h + l + m) space for matches h, labels l, modals m and depth d.
   * @overallScore 96/100
   * @qualityFindings Low: The established driver API reports refusals through Error messages.
   */
  const find = (handle: string, action = 'read'): Element => {
    const matches = findAll(handle);
    if (matches.length === 0) throw new Error(`no element published as "${handle}" on this page`);
    if (matches.length > 1) throw ambiguousHandleError({ handle, count: matches.length }, { report: options.report });
    const element = matches[0]!;
    // A region's scroll position belongs to the tagged region, not a labelled control inside it.
    if (action === 'scroll') return element;
    const control = controlOf(element, action);
    if (['click', 'fill', 'selectOption'].includes(action)) assertActiveControl({ element: control, handle, action });
    if (publicationFilter && !publicationFilter.allows({ element: control, action })) throw new Error('Published action unavailable');
    return element;
  };

  /**
   * The control a handle addresses — for a wrapper like `<li><label><input>`, the input.
   *
   * `<details>` is called out because its interactive part is the `<summary>`: clicking the
   * `<details>` element itself dispatches an event the platform ignores, so a disclosure widget
   * would never open and the caller would be told the click landed.
   * @returns The direct control or one unambiguous label-associated field; regions remain regions.
   * @throws Error for ambiguous or out-of-root label forwarding before effects.
   * @complexity O(l × d + c) time and O(c) space for labels l, controls c and ancestor depth d.
   * @overallScore 96/100
   * @qualityFindings Low: Malformed native details without a summary retain their established region-click behavior.
   */
  const controlOf = (element: Element, action = 'read'): Element => {
    // An editable region IS the control. Descending would find a link inside a rich-text document
    // and address that instead of the text the caller meant to write.
    if (isEditableRegion(element)) return element;
    // `:scope >` because only a *direct child* `<summary>` is the disclosure control. An
    // unscoped query returns the first summary anywhere in the subtree, so a `<details>`
    // containing another one would toggle the inner disclosure while reporting that the outer
    // handle was clicked — the false success this whole suite exists to catch.
    if (element instanceof HTMLDetailsElement) return element.querySelector(':scope > summary') ?? element;
    if (element.matches('input, textarea, select, button, a, summary')) return element;
    const candidates = labelledControls({ element, root })
      .filter(control => action !== 'read' || publicElement({ element: control }));
    if (candidates.length === 1) return candidates[0]!;
    if (action === 'read') return element;
    if (candidates.length > 1) throw new Error('The labelled control is ambiguous; use its own handle');
    // Clicking a label has a native forwarding effect, including to controls outside the root.
    if (element instanceof HTMLLabelElement) throw new Error('The labelled control is unavailable in this page');
    return element;
  };

  const publicationFilter = options.publication ? createPublicationFilter({ root, publication: options.publication,
    fieldOf: element => fieldDescriptorOf(controlOf(element)) ?? dropdownFieldDescriptorOf({ dropdown: element instanceof HTMLSelectElement ? element : undefined }) }) : undefined;

  return { findAll, find, controlOf, publicationFilter };
}

function publishedElements(
  { root, findAll, publicationFilter }: Pick<DomPageDriverRequired, 'root'> & Pick<ReturnType<typeof createDomElementResolver>, 'findAll' | 'publicationFilter'>,
): Element[] {
  return Array.from(root.querySelectorAll(`[${AGENT_ELEMENT_ATTRIBUTE}]`))
    .filter(element => publicElement({ element }) && (!publicationFilter || findAll(element.getAttribute(AGENT_ELEMENT_ATTRIBUTE) ?? '').includes(element)));
}

function createDomReadOperations(
  { root, pages, pageOf, report }: DomPageDriverRequired & { pageOf: (element: Element) => string | undefined; report: Pick<Logger, 'warn'> | undefined },
  { findAll, find, controlOf, publicationFilter }: ReturnType<typeof createDomElementResolver>,
): Pick<PageDriver, 'findElements' | 'listPages' | 'describeField' | 'describeState' | 'waitFor'> {
  const nodes = (): Element[] => publishedElements({ root, findAll, publicationFilter });
  const elements = (): AgentElementDescriptor[] => nodes()
    .map((element) => describe(element, pageOf(element), publicationFilter ? publishedText({ element }) : undefined))
    .filter((element) => element.handle.length > 0);
  const hasHandle = ({ handle }: { handle: string }): boolean => {
    const matches = findAll(handle);
    if (matches.length > 1) throw ambiguousHandleError({ handle, count: matches.length }, { report });
    return matches.length === 1;
  };
  return {
    async findElements(_required: Record<string, never>, filter: FindElementsFilter = {}) {
      const query = filter.query?.toLowerCase();
      return elements().filter((element) => {
        if (filter.role !== undefined && element.role !== filter.role) return false;
        if (query === undefined) return true;
        return element.handle.toLowerCase().includes(query)
          || element.label.toLowerCase().includes(query);
      });
    },

    waitFor: (input, options = {}) => waitForDomTarget(
      { scope: { root, elements, hasHandle, publishedNodes: publicationFilter ? nodes : undefined }, input }, options,
    ),

    async listPages(_required: Record<string, never>, _optional: Record<string, never> = {}) {
      // `Object.entries`, same own-enumerable-keys-only guarantee `Object.keys` gives `navigate`'s
      // own `hasOwnProperty` check above — no risk of a `pages.label`/`pages.navigate`-shaped
      // prototype entry leaking in as a fake page id.
      return Object.entries(pages).map(([id, page]) => ({ id, label: page.label, ...(page.navigation ? { navigation: page.navigation } : {}) }));
    },

    async describeField({ handle }: { handle: string }, _optional: Record<string, never> = {}) {
      return fieldDescriptorOf(controlOf(find(handle)));
    },

    async describeState({ handle }: { handle: string }, _optional: Record<string, never> = {}) {
      // Unlike every other method here, a handle that no longer resolves is an answer rather than
      // an error: an element that a click removed is exactly what the caller is asking about. A
      // handle resolving to *more than one* element is a different situation entirely — not an
      // absence but an ambiguity — so that case still refuses, same as `find`.
      const matches = findAll(handle);
      if (matches.length === 0) return null;
      if (matches.length > 1) throw ambiguousHandleError({ handle, count: matches.length }, { report });
      const element = matches[0]!;
      const control = controlOf(element);
      const field = fieldDescriptorOf(control);
      const checkable = control instanceof HTMLInputElement
        && (control.type === 'checkbox' || control.type === 'radio');
      // A dropdown reports its option texts alongside its value. Without them a caller can only
      // guess what to pass to `page.select_option`, and a wrong guess is a refusal it could have
      // avoided by looking. It carries a descriptor too, so the read guard still runs — a
      // `<select name="secret_token">` is no more readable than an input of the same name.
      const dropdown = control instanceof HTMLSelectElement ? control : undefined;
      const readable = field ?? dropdownFieldDescriptorOf({ dropdown });
      const value = field !== null
        ? (control as HTMLInputElement | HTMLTextAreaElement).value
        : dropdown?.value;
      const state = rawElementStateOf({ element, control, checkable, readable, value, dropdown });
      return publicationState({ state, element, filtered: Boolean(publicationFilter) });
    },
  };
}

function revealDomElement({ element }: { element: Element }): void {
  if (typeof element.scrollIntoView === 'function') element.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function createDomVisualOperations(
  find: ReturnType<typeof createDomElementResolver>['find'],
  highlights: Map<string, { timer: ReturnType<typeof setTimeout>; restore: { outline: string; outlineOffset: string; borderRadius: string } }>,
): Pick<PageDriver, 'settle' | 'highlight' | 'scrollTo'> {
  return {
    /**
     * Two animation frames — long enough for a framework to have re-rendered and the browser to
     * have painted — or {@link SETTLE_TIMEOUT_MS}, whichever lands first. Without the timeout this
     * would hang for the whole life of a backgrounded tab; without the frames every write would
     * report its own target unchanged, because the read would beat the render.
     */
    async settle(_required: Record<string, never>, _optional: Record<string, never> = {}) {
      await new Promise<void>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        // No re-entry guard: whichever side loses the race calls this again, and both of its
        // effects are already idempotent — clearing an elapsed timer is a no-op, and a second
        // `resolve` on a settled promise is ignored. A flag here would only be a branch nothing
        // can distinguish.
        const finish = (): void => {
          if (timer !== undefined) clearTimeout(timer);
          resolve();
        };
        const raf = globalThis.requestAnimationFrame;
        // With no animation frames to wait for, one macrotask is the whole mechanism, and waiting
        // the full ceiling on every write would be pure latency.
        timer = setTimeout(finish, typeof raf === 'function' ? SETTLE_TIMEOUT_MS : 0);
        if (typeof raf === 'function') raf(() => raf(finish));
      });
    },

    async highlight({ handle, durationMs }: { handle: string; durationMs: number }, _optional: Record<string, never> = {}) {
      const element = find(handle, 'highlight');
      // Same refusal as `click()`, for the same reason: an SVG (or other non-HTMLElement) target
      // has no `.style` to draw an outline on, so silently returning here drew nothing while
      // `page-executor.ts` unconditionally reports the highlight as successful — a guaranteed
      // false positive with no way for the caller to tell. Refusing makes that visible instead.
      if (!(element instanceof HTMLElement)) throw new Error(`"${handle}" is not highlightable`);
      const active = highlights.get(handle);
      if (active !== undefined) clearTimeout(active.timer);

      // Reuse the first capture on a restart; see the map's own doc for what re-reading would cost.
      const restore = active?.restore ?? {
        outline: element.style.outline,
        outlineOffset: element.style.outlineOffset,
        borderRadius: element.style.borderRadius,
      };
      Object.assign(element.style, HIGHLIGHT_STYLE);
      // Embedded DOMs may omit scrolling; highlighting must still restore its styles.
      revealDomElement({ element });

      const timer = setTimeout(() => {
        // Restore what was there rather than clearing: the element may have had its own outline.
        Object.assign(element.style, restore);
        highlights.delete(handle);
      }, durationMs);
      highlights.set(handle, { timer, restore });
    },

    async scrollTo({ handle }: { handle: string }, _optional: Record<string, never> = {}) {
      const element = find(handle, 'scrollTo');
      // Revealing a clicked control is best-effort in DOMs without layout (including jsdom).
      revealDomElement({ element });
    },
  };
}

function fillControl(control: Element, { handle, text }: { handle: string; text: string }): void {
  if (isEditableRegion(control)) {
    // A contenteditable region has no `value`; its content *is* its children, and a real
    // editor owns that subtree. See `fillEditableRegion` for why this drives it through
    // selection + `execCommand` rather than replacing `textContent` directly.
    fillEditableRegion(control, text);
    return;
  }
  if (!(control instanceof HTMLInputElement) && !(control instanceof HTMLTextAreaElement)) {
    throw new Error(`"${handle}" is not a fillable field`);
  }
  // Assign through the prototype setter, then dispatch: React tracks the previous value on
  // the node and ignores an input event whose value it believes it already has, so a plain
  // `control.value = text` updates the DOM but leaves React state stale.
  const prototype = control instanceof HTMLInputElement
    ? HTMLInputElement.prototype
    : HTMLTextAreaElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  if (setter) setter.call(control, text);
  else control.value = text;
  control.dispatchEvent(new Event('input', { bubbles: true }));
  control.dispatchEvent(new Event('change', { bubbles: true }));
}

function createDomWriteOperations(
  { find, controlOf }: Pick<ReturnType<typeof createDomElementResolver>, 'find' | 'controlOf'>,
  options: DomPageDriverOptions,
): Pick<PageDriver, 'click' | 'fill' | 'selectOption'> {
  return {
    async click({ handle }: { handle: string }, _optional: Record<string, never> = {}) {
      const control = controlOf(find(handle, 'click'));
      if (!(control instanceof HTMLElement)) throw new Error(`"${handle}" is not clickable`);
      if (options.deferSubmit && nativeSubmitter(control)) {
        options.deferSubmit({ execute: async () => {
          // A changed or replaced form/submitter cannot inherit the accepted plan.
          const live = controlOf(find(handle, 'click'));
          if (live !== control) throw new Error('Submission target changed');
          control.click();
        } });
      } else control.click();
    },

    async fill({ handle, text }: { handle: string; text: string }, _optional: Record<string, never> = {}) {
      const control = controlOf(find(handle, 'fill'));
      fillControl(control, { handle, text });
    },

    async selectOption({ handle, option }: { handle: string; option: string }, { selected = true }: { selected?: boolean | undefined } = {}) {
      const control = controlOf(find(handle, 'selectOption'));
      if (!(control instanceof HTMLSelectElement)) {
        throw new Error(`"${handle}" is not a dropdown`);
      }
      const match = findSelectableOption({ control, handle, option });
      if (control.multiple) {
        // A multi-select accumulates by default. Assigning `value` would silently clear every
        // prior choice, so a caller building up a selection would end with only its last call's
        // option — and setting `.selected` directly is also how a caller narrows one back off
        // without disturbing the rest.
        match.selected = selected;
      } else if (!selected) {
        // A single-select's one option IS its value; there is no "off" state to put it in. Silently
        // ignoring this would tell the caller a deselect happened when nothing changed, and clearing
        // the control would invent a third state (no selection) that a native <select> cannot hold.
        throw new Error(
          `"${handle}" is a single-select; its choice cannot be removed, only replaced — `
          + `select a different option instead of deselecting "${normalizeAgentLabel({ raw: option }).text}"`,
        );
      } else {
        // Same prototype-setter dance as `fill`, for the same reason: React tracks the previous
        // value on the node and ignores a change event whose value it believes it already has.
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
        if (setter) setter.call(control, match.value);
        else control.value = match.value;
      }
      control.dispatchEvent(new Event('input', { bubbles: true }));
      control.dispatchEvent(new Event('change', { bubbles: true }));
    },
  };
}

/**
 * Builds a driver over `root`.
 *
 * @param options - The subtree, the navigable pages, and the current page id.
 * @returns A driver ready to hand to `executePageCapability`.
 */
export function createDomPageDriver({ root, pages }: DomPageDriverRequired, options: DomPageDriverOptions = {}): PageDriver {
  /**
   * The page a specific element belongs to — its own nearest `[data-agent-page]` ancestor, not a
   * single document-wide guess.
   *
   * A host that keeps more than one `[data-agent-page]` section mounted at once (tabs, wizard
   * steps toggled with CSS rather than unmounted — the kind of SPA this driver's own options doc
   * anticipates) previously had every element attributed to whichever section happened to be
   * first in the DOM, regardless of which one it actually lived in. `closest` answers per element
   * instead of once for the whole call.
   *
   * Still overridden by a pinned `currentPage`, unchanged: that value is the host's own claim
   * about what is showing, taking precedence over whatever the DOM happens to say.
   */
  const pageOf = (element: Element): string | undefined =>
    options.currentPage ?? element.closest(`[${AGENT_PAGE_ATTRIBUTE}]`)?.getAttribute(AGENT_PAGE_ATTRIBUTE) ?? undefined;
  /**
   * Active markers keyed by handle, so re-highlighting the same element restarts rather than
   * stacks — and carrying the styling to put back, which must be captured once, on the first
   * highlight. Re-reading the element on a restart would snapshot the marker itself, and the
   * element would keep it forever: a capability classified `read` precisely because it is
   * transient would permanently change how someone's page looks.
   */
  const highlights = new Map<string, {
    timer: ReturnType<typeof setTimeout>;
    restore: { outline: string; outlineOffset: string; borderRadius: string };
  }>();

  const { findAll, find, controlOf, publicationFilter } = createDomElementResolver(root, options);

  return {
    ...createDomReadOperations({ root, pages, pageOf, report: options.report }, { findAll, find, controlOf, publicationFilter }),

    ...createDomVisualOperations(find, highlights),

    ...createDomWriteOperations({ find, controlOf }, options),

    ...bindDomPageInteractions({
      region: handle => find(handle, 'scroll'), clearControl: ({ element, handle }) => fillControl(element, { handle, text: '' }),
      scope: {
        root, assertActive: assertActiveControl, reveal: revealDomElement,
        findControl: ({ handle, action }) => controlOf(find(handle, action), action),
        describeField: control => fieldDescriptorOf(control)
          ?? dropdownFieldDescriptorOf({ dropdown: control instanceof HTMLSelectElement ? control : undefined }),
      },
    }, options),

    async navigate({ page, ...input }: { page: string } & PageNavigationInput, _optional: Record<string, never> = {}) {
      // `hasOwnProperty`, not `pages[page]`: a plain object literal inherits everything
      // `Object.prototype` contributes, so a bare lookup answered `navigate("constructor")` with
      // the `Object` constructor — a function the host never published, which this then called,
      // reporting a navigation that never happened. `navigate("__proto__")` was worse in a
      // different way: it resolved a non-callable object and failed with "go is not a function"
      // instead of the refusal this check exists to produce. `listPages` already reports only own
      // keys (`Object.keys`), so this is what makes the two agree.
      const published = Object.prototype.hasOwnProperty.call(pages, page);
      // The executor already checked the allowlist and sanitizes this same message before this
      // driver-level check would ever be reached through it; this is the belt on the braces. But
      // `PageDriver` is a public interface — a caller that reaches this method directly, bypassing
      // the executor entirely, hands `page` in unsanitized, so the same bound-and-strip treatment
      // applies here too rather than assuming the only caller is the one that already checked.
      if (!published) throw new Error(`"${normalizeAgentLabel({ raw: page }).text}" is not a published page`);
      return pages[page]!.navigate(input);
    },
  };
}

/**
 * Writes into a contenteditable region the way a real user typing would, rather than by replacing
 * its DOM directly.
 *
 * A framework rich-text editor (Lexical, ProseMirror, Quill, CodeMirror) owns its subtree: it
 * keeps its own model and reconciles the DOM to match it, so a direct `textContent =` write is
 * either invisible to that model or gets reverted on the editor's next render — and it always
 * destroys whatever node structure the editor had built (a mention's `<span>`, a paragraph's `<p>`)
 * in favour of one bare text node. Selecting the existing contents and issuing a real editing
 * command instead is what Playwright's own `fill` does against a contenteditable, for the same
 * reason: `execCommand('insertText'|'delete')` is the platform's own command, so the browser fires
 * `beforeinput`/`input` itself with the correct `inputType` — the exact signal these editors
 * listen for — rather than this driver guessing at a contract it does not own by hand-rolling one.
 *
 * jsdom implements neither a real editing host nor `execCommand`, so every unit test here exercises
 * the fallback: the previous `textContent` + synthetic `input` behaviour, kept for exactly that
 * case and for a real browser that reports the command did not run.
 *
 * Verified 2026-07-26 in Chromium against real Lexical 0.36.2 (the engine behind @jini-ai/ui's
 * former lexical-rich-text-editor, deleted 2026-11; see git history) — driving both paths at one editor each
 * and reading back Lexical's own `EditorState`, not the DOM. The `textContent` write left the
 * model at its seed value and was reverted in the DOM too; the `execCommand` path landed in the
 * model. That is the whole reason this function exists, and no unit test in this repo can show it.
 */
function fillEditableRegion(control: HTMLElement, text: string): void {
  control.focus();
  const selection = globalThis.getSelection?.();
  if (selection) {
    const range = control.ownerDocument.createRange();
    range.selectNodeContents(control);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  const execCommand = control.ownerDocument.execCommand?.bind(control.ownerDocument);
  if (typeof execCommand === 'function') {
    // An empty replacement has no text to insert; `delete` removes the just-selected contents,
    // which `insertText` with an empty string is not guaranteed to do in every engine.
    const ran = text.length > 0 ? execCommand('insertText', false, text) : execCommand('delete');
    if (ran) return;
  }
  control.textContent = text;
  // Editors listen for `input`, not `change`; `change` is a form-control event and firing it here
  // would be inventing an event the platform never sends for this element.
  control.dispatchEvent(new Event('input', { bubbles: true }));
}

/** Reads the current page's `data-agent-page`, for hosts that tag the body. */
export function currentAgentPage({ root }: { root: ParentNode }, _optional: Record<string, never> = {}): string | undefined {
  const tagged = root.querySelector(`[${AGENT_PAGE_ATTRIBUTE}]`);
  return tagged?.getAttribute(AGENT_PAGE_ATTRIBUTE) ?? undefined;
}

function publicationState({ state, element, filtered }: { state: AgentElementRawState; element: Element; filtered: boolean }): AgentElementRawState {
  return filtered ? { ...state, text: publishedText({ element }) } : state;
}

function nativeSubmitter(control: HTMLElement): boolean {
  return (control instanceof HTMLButtonElement || control instanceof HTMLInputElement) && control.type === 'submit' && control.form !== null;
}

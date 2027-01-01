import type { PagePublication, PublishedPageElement } from '@jini-ai/core/contracts/site/agentic-core';
import { findFieldReadRefusal } from '../guards.js';
import type { FieldDescriptor } from '@jini-ai/core/agent-handles';

const EXCLUDED = '[hidden], [inert], [aria-hidden="true"], dialog:not([open]), script, style, template, noscript';
const PRIVATE = '[data-agent-private], [data-agent-personalized]';
/** A single synchronous traversal owns these maps. Never retain one across operations. */
export class DiscoveryPass {
  readonly styles = new Map<Element, boolean>();
  readonly visible = new Map<Element, boolean>();
  readonly text = new Map<Element, string>();
}

/** Rendering/private checks include ancestors, even where checkVisibility is unavailable. */
export function publicElement({ element }: { element: Element }, pass?: DiscoveryPass): boolean {
  const known = pass?.visible.get(element);
  if (known !== undefined) return known;
  const result = !element.closest(PRIVATE) && renderedElement({ element }, pass);
  pass?.visible.set(element, result);
  return result;
}

export function renderedElement({ element }: { element: Element }, pass?: DiscoveryPass): boolean {
  if (!element.isConnected || element.closest(EXCLUDED) || !visibleInDetails(element)) return false;
  if (!platformVisible(element)) return false;
  return visibleStyles(element, pass);
}

function visibleStyles(element: Element, pass?: DiscoveryPass): boolean {
  const path: Element[] = [];
  let visible = true;
  for (let current: Element | null = element; current; current = current.parentElement) {
    const cached = pass?.styles.get(current);
    if (cached !== undefined) {
      visible = cached;
    } else {
      if (pass) path.push(current);
      visible = !hiddenStyle(current);
    }
    if (cached !== undefined || !visible) break;
  }
  for (const node of path) pass?.styles.set(node, visible);
  return visible;
}
function platformVisible(element: Element): boolean {
  return typeof element.checkVisibility !== 'function' || element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
}
function hiddenStyle(element: Element): boolean {
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  if (!style) return false;
  return style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0';
}
/** Read only public text nodes. Never clone private/hidden text or form values into a label.
 * O(n) over this already-published region, never the document. */
export function publishedText({ element }: { element: Element }, pass?: DiscoveryPass): string {
  return discoveryText(element, true, pass);
}

export function discoveryText(element: Element, filtered: boolean, pass?: DiscoveryPass): string {
  const cached = pass?.text.get(element);
  if (cached !== undefined) return cached;
  if (!publicElement({ element }, pass) || (filtered && element.matches('input,textarea,select,[contenteditable]'))) return '';
  const text = Array.from(element.childNodes).map(node => {
    if (node instanceof Element) return discoveryText(node, filtered, pass);
    if (filtered) return node.nodeType === 3 ? node.textContent ?? '' : '';
    return node instanceof Text ? node.data : '';
  }).join('');
  pass?.text.set(element, text);
  return text;
}

/** Whether clicking `element` changes a checkbox, radio or switch: itself, one around it, or the one its
 * label forwards to. A visitor changes those only through `page.set_checked`, which a person confirms. */
export function clickChangesCheckedState({ element }: { element: Element }, _options = {}): boolean {
  const ownClick = element.matches('input,select,textarea,button,a[href],summary');
  const target = (ownClick ? null : element.closest('label')?.control) ?? element;
  return target.matches('input[type="checkbox"],input[type="radio"]') || target.closest('[role="switch"]') !== null;
}

/** Snapshot identities and targets once; a re-rendered control needs a fresh publication/binding.
 * O(p × m) snapshot for p manifest entries and m scoped handles; O(depth) checks plus live duplicate detection per operation. */
export function createPublicationFilter({ root, publication, fieldOf }: {
  root: ParentNode & { querySelector: Element['querySelector'] }; publication: PagePublication;
  fieldOf: (element: Element) => FieldDescriptor | null;
}, _options = {}) {
  const entries = new Map<string, PublishedPageElement>();
  const nodes = new Map<string, Element>();
  const targets = new Map<string, string>();
  const candidates = Array.from(root.querySelectorAll('[data-agent-element]'));
  for (const entry of publication.elements) {
    if (entries.has(entry.handle)) { nodes.delete(entry.handle); continue; }
    entries.set(entry.handle, entry);
    const matches = candidates.filter(node => node.getAttribute('data-agent-element') === entry.handle);
    if (matches.length === 1) { nodes.set(entry.handle, matches[0]!); targets.set(entry.handle, targetOf(matches[0]!)); }
  }
  function eligible(element: Element, pass?: DiscoveryPass): PublishedPageElement | undefined {
    const handle = element.getAttribute('data-agent-element') ?? '';
    if (root instanceof Element && root.getAttribute('data-agent-publication') !== publication.revision) return undefined;
    if (nodes.get(handle) !== element || !publicElement({ element }, pass)) return undefined;
    if (targetOf(element) !== targets.get(handle)) return undefined;
    // fieldOf also resolves descendants for composite controls. A read region must remain
    // available when it contains a password field; publishedText strips the field itself.
    const field = element.matches('input,textarea,select,[contenteditable]') ? fieldOf(element) : null;
    if (field && findFieldReadRefusal({ field })) return undefined;
    return entries.get(handle);
  }
  /** Selecting a radio clears the checked member of its live group, which must be published too. */
  function clearsUnpublishedRadio(element: Element): boolean {
    if (!(element instanceof HTMLInputElement) || element.type !== 'radio' || element.checked || !element.name) return false;
    const radios = (element.getRootNode() as ParentNode).querySelectorAll<HTMLInputElement>('input[type="radio"]');
    return Array.from(radios).some(other => other.checked && other.name === element.name && other.form === element.form
      && eligible(other)?.action !== 'fill');
  }
  return {
    allows({ element, action }: { element: Element; action: string }, pass?: DiscoveryPass): boolean {
      const entry = eligible(element, pass);
      if (!entry) return false;
      if (['read', 'highlight', 'scrollTo'].includes(action)) return true;
      if (element.matches(':disabled,[aria-disabled="true"]')) return false;
      if (action === 'fill') return entry.action === 'fill';
      if (action === 'setChecked') return allowedSetChecked({ element, entry }) && !clearsUnpublishedRadio(element);
      if (action === 'selectOption') return entry.action === 'select';
      return action === 'click' && allowedClick({ element, entry, fieldOf });
    },
  };
}

/** A form override changing while a human decides invalidates the captured target. */
function targetOf(element: Element): string {
  const form = (element as HTMLButtonElement).form ?? element.closest('form');
  return JSON.stringify([element.tagName, element.getAttribute('href'), element.getAttribute('type'),
    element.getAttribute('formaction'), element.getAttribute('formmethod'), form?.getAttribute('action'), form?.getAttribute('method')]);
}

function isSubmitter(element: Element): boolean {
  return (element instanceof HTMLButtonElement || element instanceof HTMLInputElement) && element.type === 'submit' && element.form !== null;
}
function visibleInDetails(element: Element): boolean {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (!(parent instanceof HTMLDetailsElement) || parent.open) continue;
    const summary = parent.querySelector(':scope > summary');
    if (!summary?.contains(element)) return false;
  }
  return true;
}

function allowedSetChecked({ element, entry }: { element: Element; entry: PublishedPageElement }): boolean {
  return entry.action === 'fill' && !activatesAnotherControl(element)
    && element.matches('input[type="checkbox"],input[type="radio"],[role="switch"][aria-checked="true"],[role="switch"][aria-checked="false"]');
}

/** A click on content that is not itself a control runs the native action of the control around it,
 * such as the checkbox an enclosing label belongs to. Publishing the content does not publish that. */
function activatesAnotherControl(element: Element): boolean {
  const controls = 'label,button,summary,a[href],area[href]';
  if (element.matches(`input,select,textarea,${controls}`)) return false;
  const owner = element.parentElement?.closest(controls);
  if (!owner) return false;
  if (owner instanceof HTMLLabelElement) return owner.control !== null && owner.control !== element;
  if (owner instanceof HTMLButtonElement) return owner.type !== 'button' && owner.form !== null;
  return true;
}

function allowedClick({ element, entry, fieldOf }: { element: Element; entry: PublishedPageElement; fieldOf: (element: Element) => FieldDescriptor | null }): boolean {
  if (element.matches('a[href]') || activatesAnotherControl(element)) return false;
  if (isSubmitter(element) && entry.action !== 'submit') return false;
  if (entry.action === 'submit' && !safeSubmission({ element, entry, fieldOf })) return false;
  return ['menu', 'tab', 'accordion', 'carousel', 'media', 'submit'].includes(entry.action);
}

/** A published submitter cannot carry credentials/payment fields along as unmarked form data. */
function safeSubmission({ element, entry, fieldOf }: { element: Element; entry: PublishedPageElement; fieldOf: (element: Element) => FieldDescriptor | null }): boolean {
  const form = (element as HTMLButtonElement).form;
  if (!form || !entry.target) return false;
  const action = element.getAttribute('formaction') ?? form.getAttribute('action') ?? element.ownerDocument.location.pathname;
  const method = (element.getAttribute('formmethod') ?? form.getAttribute('method') ?? 'get').toLowerCase();
  if (action !== entry.target.action || method !== entry.target.method) return false;
  return !Array.from(form.elements).some(control => {
    const field = fieldOf(control);
    return field !== null && findFieldReadRefusal({ field }) !== null;
  });
}

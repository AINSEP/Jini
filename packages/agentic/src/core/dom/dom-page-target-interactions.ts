import { joinRegionParts, type RegionPart } from './region-text-parts.js';
import { ToolInputError } from '@jini-ai/core';
import type { FieldDescriptor } from '@jini-ai/core/agent-handles';
import type { ReorderPageList } from '@jini-ai/core/contracts/site/agentic-dom';
import { assertPageFieldWritable, findFieldReadRefusal } from '../guards.js';
import type { PageDriver } from '../page-driver.js';
import { bindDomPointerInteractions } from './dom-page-visual-operations.js';
import { publicElement, publishedText } from './publication-filter.js';

export interface DomTargetScope {
  readonly root: ParentNode;
  readonly region: (handle: string) => Element;
  readonly findControl: (required: { handle: string; action: string }) => Element;
  readonly assertActive: (required: { element: Element; handle: string; action: string }) => void;
  readonly describeField: (control: Element, options?: { includeSwitch?: boolean }) => FieldDescriptor | null;
  readonly reveal: (required: { element: Element }) => void;
}

type ControlTarget = { scope: DomTargetScope; handle: string; action: string };
type SignalOptions = { signal?: AbortSignal };

function checkedControl({ scope, handle, action }: ControlTarget): Element {
  const element = scope.findControl({ handle, action });
  scope.assertActive({ element, handle, action });
  return element;
}

function assertCheckedStateAllowed({ scope, element }: { scope: DomTargetScope; element: Element }): void {
  // A checked bit is a field value, even when the requested change would be a no-op.
  if (protectedField({ scope, element }, { includeSwitch: true })) {
    throw new ToolInputError({ message: 'Refusing to read or change the checked state of a protected field.' });
  }
}

function checkedState({ scope, element }: { scope: DomTargetScope; element: Element }): boolean {
  assertCheckedStateAllowed({ scope, element });
  if (nativeCheckable(element)) return element.checked;
  const aria = element.getAttribute('aria-checked');
  if (element.getAttribute('role') === 'switch' && (aria === 'true' || aria === 'false')) return aria === 'true';
  throw new ToolInputError({ message: 'Select a published checkbox, radio or switch with an explicit checked state.' });
}

function nativeCheckable(element: Element): element is HTMLInputElement {
  return element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type);
}

function unsafeSwitchActivation(element: HTMLElement): boolean {
  if (element instanceof HTMLButtonElement) return element.type !== 'button' && element.form !== null;
  if (element instanceof HTMLInputElement) return ['submit', 'reset', 'image', 'file'].includes(element.type);
  return element.matches('a[href], label, summary');
}

function applyChecked({ element, checked }: { element: Element; checked: boolean }): void {
  if (element instanceof HTMLInputElement && element.type === 'radio' && !checked) {
    // Native activation can select a radio but cannot deselect it. Notify hosts of the explicit change.
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')?.set;
    setter?.call(element, false);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }
  if (!(element instanceof HTMLElement) || unsafeSwitchActivation(element)) {
    throw new ToolInputError({ message: 'The switch must expose an activatable control that does not submit a form.' });
  }
  element.click();
}

async function setChecked(
  { target, checked }: { target: ControlTarget; checked: boolean },
  { signal }: SignalOptions = {},
): Promise<{ checked: boolean; changed: boolean }> {
  const { scope } = target;
  const element = checkedControl(target);
  const before = checkedState({ scope, element });
  if (before === checked) return { checked, changed: false };
  scope.reveal({ element });
  signal?.throwIfAborted();
  if (checkedControl(target) !== element) throw new ToolInputError({ message: 'The checked control changed. Inspect the page before trying again.' });
  // The same element can acquire protected field attributes while being revealed.
  assertCheckedStateAllowed({ scope, element });
  applyChecked({ element, checked });
  // Give handlers a microtask to replace a controlled switch before observing the live state.
  await Promise.resolve();
  signal?.throwIfAborted();
  const after = checkedState({ scope, element: checkedControl(target) });
  return { checked: after, changed: after !== before };
}

function protectedField(
  { scope, element }: { scope: DomTargetScope; element: Element },
  options: { includeSwitch?: boolean } = {},
): boolean {
  const field = scope.describeField(element, options);
  return field !== null && findFieldReadRefusal({ field }) !== null;
}

const BLOCK_TEXT = 'address,article,aside,blockquote,br,dd,div,dl,dt,fieldset,figcaption,figure,footer,form,h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,p,pre,section,table,td,th,tr,ul';

const VISIBLE_VALUE_TYPES = Object.freeze(['text', 'search', 'email', 'tel', 'url', 'number', 'date', 'datetime-local', 'month', 'time', 'week']);

function visibleFieldText({ scope, element }: { scope: DomTargetScope; element: Element }): string {
  if (protectedField({ scope, element })) return '';
  if (element instanceof HTMLSelectElement) return Array.from(element.selectedOptions, option => option.label).join(' ');
  if (element instanceof HTMLTextAreaElement) return element.value;
  if (element instanceof HTMLInputElement && VISIBLE_VALUE_TYPES.includes(element.type)) return element.value;
  return '';
}

const EXACT_TEXT = 'pre,[contenteditable]:not([contenteditable="false"])';

function regionParts({ scope, element, exact }: { scope: DomTargetScope; element: Element; exact: boolean }): RegionPart[] {
  if (!publicElement({ element })) return [];
  // Use current values, never textarea defaults or the list of unselected options.
  if (element.matches('input,textarea,select')) return [{ text: visibleFieldText({ scope, element }), exact: true }];
  if (element.hasAttribute('contenteditable') && protectedField({ scope, element })) return [];
  const keep = exact || element.matches(EXACT_TEXT);
  if (keep && element instanceof HTMLBRElement) return [{ text: '\n', exact: true }];
  const parts = Array.from(element.childNodes).flatMap((node): RegionPart[] => {
    if (node instanceof Element) return regionParts({ scope, element: node, exact: keep });
    return node instanceof Text ? [{ text: node.data, exact: keep }] : [];
  });
  return element.matches(BLOCK_TEXT) ? blockParts({ parts, keep }) : parts;
}

function blockParts({ parts, keep }: { parts: RegionPart[]; keep: boolean }): RegionPart[] {
  const edge: RegionPart = keep ? { boundary: true } : { text: ' ', exact: false };
  return [edge, ...parts, edge];
}

function inProtectedEditor({ scope, element }: { scope: DomTargetScope; element: Element }): boolean {
  // A handle inside a credential editor cannot bypass the guard, including under contenteditable=false.
  for (let editor = element.closest('[contenteditable]'); editor; editor = editor.parentElement?.closest('[contenteditable]') ?? null) {
    if (protectedField({ scope, element: editor })) return true;
  }
  return false;
}

function readRegion({ scope, handle, visitor }: { scope: DomTargetScope; handle: string; visitor: boolean }): string {
  const element = scope.region(handle);
  if (inProtectedEditor({ scope, element })) return '';
  // Published visitor text never includes field or editor values, so it is all layout whitespace.
  if (visitor) return joinRegionParts({ parts: [{ text: publishedText({ element }), exact: false }] });
  return joinRegionParts({ parts: regionParts({ scope, element, exact: element.closest(EXACT_TEXT) !== null }) });
}

function bindTrustedTargetInteractions(
  { scope }: { scope: DomTargetScope },
  { reorder }: { reorder?: ReorderPageList | undefined } = {},
): Pick<PageDriver, 'hover' | 'drag' | 'setChecked'> {
  return {
    ...bindDomPointerInteractions({ scope }, { reorder }),
    setChecked: ({ handle, checked }, options = {}) => setChecked({ target: { scope, handle, action: 'setChecked' }, checked }, options),
  };
}

export function bindDomTargetInteractions(
  { scope, clearControl }: { scope: DomTargetScope; clearControl: (required: { element: Element; handle: string }) => void },
  { reorder, visitor }: { reorder?: ReorderPageList | undefined; visitor: boolean },
): Pick<PageDriver, 'hover' | 'drag' | 'setChecked' | 'readText' | 'clear'> {
  return {
    ...(!visitor ? bindTrustedTargetInteractions({ scope }, { reorder }) : {}),
    async readText({ handle }, { signal } = {}): Promise<string> {
      signal?.throwIfAborted();
      return readRegion({ scope, handle, visitor });
    },
    async clear({ handle }, { signal } = {}): Promise<void> {
      const target = { scope, handle, action: 'fill' };
      const element = checkedControl(target);
      assertPageFieldWritable({ field: scope.describeField(element), handle, verb: 'clear' });
      scope.reveal({ element });
      signal?.throwIfAborted();
      if (checkedControl(target) !== element) throw new ToolInputError({ message: 'The clear target changed. Inspect the page before trying again.' });
      assertPageFieldWritable({ field: scope.describeField(element), handle, verb: 'clear' });
      clearControl({ element, handle });
    },
  };
}

import { ToolInputError } from '@jini-ai/core';
import type { FieldDescriptor } from '@jini-ai/core/agent-handles';
import type { ReorderPageList } from '@jini-ai/core/contracts/site/agentic-dom';
import { assertPageFieldWritable, findFieldReadRefusal } from '../guards.js';
import type { PageDriver } from '../page-driver.js';
import { dragPageTarget } from './dom-page-drag.js';
import { publicElement, publishedText } from './publication-filter.js';

export interface DomTargetScope {
  readonly root: ParentNode;
  readonly region: (handle: string) => Element;
  readonly findControl: (required: { handle: string; action: string }) => Element;
  readonly assertActive: (required: { element: Element; handle: string; action: string }) => void;
  readonly describeField: (control: Element) => FieldDescriptor | null;
  readonly reveal: (required: { element: Element }) => void;
}

type ControlTarget = { scope: DomTargetScope; handle: string; action: string };
type SignalOptions = { signal?: AbortSignal };

function checkedControl({ scope, handle, action }: ControlTarget): Element {
  const element = scope.findControl({ handle, action });
  scope.assertActive({ element, handle, action });
  return element;
}

function hoverEvents({ scope, element, signal }: { scope: DomTargetScope; element: Element; signal?: AbortSignal | undefined }): void {
  const { x, y, width, height } = element.getBoundingClientRect();
  const pointer = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
  const coordinates = { clientX: x + width / 2, clientY: y + height / 2, pointerType: 'mouse', pointerId: 1, isPrimary: true };
  // Compatibility mouse events also reach app handlers such as onMouseEnter.
  const canHover = (): boolean => scope.root.contains(element) && publicElement({ element });
  for (const phase of ['over', 'enter', 'move']) {
    if (!canHover()) return;
    const init = { ...coordinates, bubbles: phase !== 'enter', composed: phase !== 'enter', cancelable: phase !== 'enter' };
    signal?.throwIfAborted();
    element.dispatchEvent(new pointer(`pointer${phase}`, init));
    signal?.throwIfAborted();
    if (canHover()) element.dispatchEvent(new MouseEvent(`mouse${phase}`, init));
  }
}

function checkedState({ element }: { element: Element }): boolean {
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
  const element = checkedControl(target);
  const before = checkedState({ element });
  if (before === checked) return { checked, changed: false };
  target.scope.reveal({ element });
  signal?.throwIfAborted();
  if (checkedControl(target) !== element) throw new ToolInputError({ message: 'The checked control changed. Inspect the page before trying again.' });
  applyChecked({ element, checked });
  // Give handlers a microtask to replace a controlled switch before observing the live state.
  await Promise.resolve();
  signal?.throwIfAborted();
  const after = checkedState({ element: checkedControl(target) });
  return { checked: after, changed: after !== before };
}

function protectedField({ scope, element }: { scope: DomTargetScope; element: Element }): boolean {
  const field = scope.describeField(element);
  return field !== null && findFieldReadRefusal({ field }) !== null;
}

const BLOCK_TEXT = 'address,article,aside,blockquote,br,dd,div,dl,dt,fieldset,figcaption,figure,footer,form,h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,p,pre,section,table,td,th,tr,ul';

const VISIBLE_VALUE_TYPES = new Set(['text', 'search', 'email', 'tel', 'url', 'number', 'date', 'datetime-local', 'month', 'time', 'week']);

function visibleFieldText({ scope, element }: { scope: DomTargetScope; element: Element }): string {
  if (protectedField({ scope, element })) return '';
  if (element instanceof HTMLSelectElement) return Array.from(element.selectedOptions, option => option.label).join(' ');
  if (element instanceof HTMLTextAreaElement) return element.value;
  if (element instanceof HTMLInputElement && VISIBLE_VALUE_TYPES.has(element.type)) return element.value;
  return '';
}

function regionText({ scope, element }: { scope: DomTargetScope; element: Element }): string {
  if (!publicElement({ element })) return '';
  // Use current values, never textarea defaults or the list of unselected options.
  if (element.matches('input,textarea,select')) return visibleFieldText({ scope, element });
  if (element.hasAttribute('contenteditable') && protectedField({ scope, element })) return '';
  const text = Array.from(element.childNodes, node => {
    if (node instanceof Element) return regionText({ scope, element: node });
    return node instanceof Text ? node.data : '';
  }).join('');
  return element.matches(BLOCK_TEXT) ? ` ${text} ` : text;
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
  return visitor ? publishedText({ element }) : regionText({ scope, element });
}

function bindTrustedTargetInteractions(
  { scope }: { scope: DomTargetScope },
  { reorder }: { reorder?: ReorderPageList | undefined } = {},
): Pick<PageDriver, 'hover' | 'drag' | 'setChecked'> {
  return {
    async hover({ handle }, { signal } = {}): Promise<void> {
      const element = scope.region(handle);
      scope.assertActive({ element, handle, action: 'hover' });
      signal?.throwIfAborted();
      scope.reveal({ element });
      hoverEvents({ scope, element, signal });
    },
    drag: (input, options = {}) => dragPageTarget({ scope, input, reorder }, options),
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

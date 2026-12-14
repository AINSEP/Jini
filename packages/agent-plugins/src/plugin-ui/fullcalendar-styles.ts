/**
 * @file Adopt FullCalendar's injected `<style data-fullcalendar>` into the plugin's vendor layer.
 *
 * FullCalendar injects its stylesheet at run time, outside the plugin's scoped CSS. This opt-in
 * helper watches the injected document's head, hands each sheet's text to
 * `controller.addVendorSheet`, and only then disables the original element, so the calendar is
 * never unstyled. It updates on text changes, unloads on removal, and restores each element's
 * enabled state on dispose. Pass only a document whose FullCalendar styles the host owns:
 * unrelated style tags are never touched, and one observer covers every mount of the plugin.
 */
import { PluginUiError, assertPluginUiId } from '../core/plugin-ui/layers.js';
import type { PluginUiLookController } from './look-controller.js';

export interface FullCalendarStyleAdoption {
  /** Re-read every watched sheet, for CSSOM changes (insertRule) that fire no mutation event. */
  refresh(): void;
  /** Unload adopted sheets, restore the original elements and stop observing. */
  dispose(): void;
}

interface Adopted {
  readonly css: string;
  readonly unload: () => void;
  readonly wasDisabled: boolean;
}

const source = 'style[data-fullcalendar]';

/** The sheet's text, or its CSSOM rules when a script built it with insertRule. */
function styleText(element: HTMLStyleElement): string {
  const text = element.textContent ?? '';
  if (text.trim()) return text;
  const rules = element.sheet?.cssRules;
  if (!rules) return '';
  return Array.from(rules, rule => rule.cssText).join('\n');
}

/**
 * Keep one plugin's FullCalendar styles adopted for the life of the returned handle.
 * @param required.controller The look controller whose vendor layer receives the CSS.
 * @param required.document The document whose head is watched; its own MutationObserver is used.
 * @param required.pluginId The plugin the vendor CSS is scoped to.
 * @complexity O(s) per mutation batch for s matching style elements.
 */
export function adoptFullCalendarStyles(
  required: { controller: Pick<PluginUiLookController, 'addVendorSheet'>; document: Document; pluginId: string },
  optional: { onRefusal?: (error: PluginUiError) => void } = {},
): FullCalendarStyleAdoption {
  const { controller, document, pluginId } = required;
  assertPluginUiId(pluginId);
  const Observer = document.defaultView?.MutationObserver;
  if (!Observer) throw new PluginUiError('FullCalendar style adoption needs a document whose window has MutationObserver.');
  let disposed = false;
  const adopted = new Map<HTMLStyleElement, Adopted>();

  const release = (element: HTMLStyleElement) => {
    const entry = adopted.get(element);
    if (!entry) return;
    adopted.delete(element);
    entry.unload();
    element.disabled = entry.wasDisabled;
  };

  const replace = (element: HTMLStyleElement, css: string, current: Adopted | undefined) => {
    let unload: () => void;
    try {
      unload = controller.addVendorSheet({ pluginId, css }, { source });
    } catch (error) {
      // The replacement failed, so restore the original rather than keep stale adopted CSS.
      release(element);
      if (!(error instanceof PluginUiError)) throw error;
      optional.onRefusal?.(error);
      return;
    }
    const wasDisabled = current?.wasDisabled ?? Boolean(element.disabled);
    current?.unload();
    adopted.set(element, { css, unload, wasDisabled });
    element.disabled = true;
  };

  const sync = (element: HTMLStyleElement) => {
    const css = styleText(element);
    if (!css.trim()) { release(element); return; }
    const current = adopted.get(element);
    if (!current && element.disabled) return;
    if (current?.css === css) {
      element.disabled = true;
      return;
    }
    replace(element, css, current);
  };

  const syncAll = () => {
    if (disposed) return;
    const present = new Set(Array.from(document.head.querySelectorAll<HTMLStyleElement>(source)));
    for (const element of [...adopted.keys()]) if (!present.has(element)) release(element);
    for (const element of present) sync(element);
  };

  const observer = new Observer(() => syncAll());
  function dispose() {
    disposed = true;
    observer.disconnect();
    for (const element of [...adopted.keys()]) release(element);
  }
  try {
    observer.observe(document.head, { childList: true, subtree: true, characterData: true, attributeFilter: ['data-fullcalendar'] });
    syncAll();
  } catch (error) {
    dispose();
    throw error;
  }

  return {
    refresh: syncAll,
    dispose,
  };
}

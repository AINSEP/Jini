/**
 * @file Runtime look switching for plugin UI mounted in the host page.
 *
 * Every look's sheets stay loaded; each is scoped to roots whose `data-jini-look` names that look.
 * Switching a look only changes that attribute on the plugin's roots, so the page restyles at once
 * with no reload and no sheet churn. The document is injected so hosts and tests choose the realm.
 */
import {
  PLUGIN_UI_LAYER_ORDER, PLUGIN_UI_LOOK_ATTRIBUTE, PLUGIN_UI_ROOT_ATTRIBUTE, PluginUiError,
  assertPluginUiId, assertPluginUiLook, pluginUiRootSelector, type PluginUiLook, type PluginUiSheetLook,
} from './layers.js';
import { scopePluginLookCss } from './scope-css.js';

export interface PluginUiLookController {
  /** Stamp the stored look on a newly mounted root that carries `data-jini-plugin`. */
  applyTo(root: Element): PluginUiLook;
  /** Switch every mounted root of the plugin, and remember the look for roots mounted later. */
  setLook(required: { pluginId: string; look: PluginUiLook }): void;
  getLook(required: { pluginId: string }): PluginUiLook;
  /** Load a host sheet for one look. Returns a function that unloads it. */
  addSheet(required: { look: PluginUiSheetLook; css: string }, optional?: { pluginId?: string; source?: string }): () => void;
  /** Unload every sheet this controller added. Root attributes are left as they are. */
  destroy(): void;
}

interface SheetHandle {
  remove(): void;
}

type AdoptingDocument = Document & { adoptedStyleSheets: CSSStyleSheet[] };

function adoptingDocument(document: Document): AdoptingDocument | undefined {
  const view = document.defaultView as (Window & { CSSStyleSheet?: typeof CSSStyleSheet }) | null;
  const candidate = document as Partial<AdoptingDocument>;
  if (!Array.isArray(candidate.adoptedStyleSheets) || typeof view?.CSSStyleSheet?.prototype?.replaceSync !== 'function') return;
  return document as AdoptingDocument;
}

// Constructed sheets are not inline <style> elements, so a host CSP without 'unsafe-inline' still
// accepts them. The <style> fallback covers realms without constructable stylesheets.
function loadSheet(document: Document, text: string): SheetHandle {
  const adopting = adoptingDocument(document);
  if (adopting) {
    const sheet = new (document.defaultView as Window & { CSSStyleSheet: typeof CSSStyleSheet }).CSSStyleSheet();
    sheet.replaceSync(text);
    adopting.adoptedStyleSheets = [...adopting.adoptedStyleSheets, sheet];
    return { remove: () => { adopting.adoptedStyleSheets = adopting.adoptedStyleSheets.filter(item => item !== sheet); } };
  }
  const style = document.createElement('style');
  style.textContent = text;
  document.head.append(style);
  return { remove: () => style.remove() };
}

function rootPluginId(root: Element): string {
  const pluginId = root.getAttribute(PLUGIN_UI_ROOT_ATTRIBUTE);
  if (pluginId === null) {
    throw new PluginUiError(`A plugin UI root needs the ${PLUGIN_UI_ROOT_ATTRIBUTE} attribute; mount the element the fragment reader returns.`);
  }
  assertPluginUiId(pluginId);
  return pluginId;
}

/**
 * @param optional.looks Looks restored from host settings, by plugin id.
 * @param optional.defaultLook The look for plugins with no stored choice. Defaults to `own`.
 * @complexity O(r) per switch for r mounted roots of that plugin.
 */
export function createPluginUiLookController(
  required: { document: Document },
  optional: { looks?: Readonly<Record<string, PluginUiLook>>; defaultLook?: PluginUiLook } = {},
): PluginUiLookController {
  const { document } = required;
  const { defaultLook = 'own' } = optional;
  assertPluginUiLook(defaultLook);
  const looks = new Map<string, PluginUiLook>();
  for (const [pluginId, look] of Object.entries(optional.looks ?? {})) {
    assertPluginUiId(pluginId);
    assertPluginUiLook(look);
    looks.set(pluginId, look);
  }
  const sheets = new Set<SheetHandle>();
  // Repeating the order statement is harmless, and it keeps the order right if the host forgot it.
  sheets.add(loadSheet(document, PLUGIN_UI_LAYER_ORDER));

  const getLook = ({ pluginId }: { pluginId: string }) => looks.get(pluginId) ?? defaultLook;
  return {
    getLook,
    applyTo(root) {
      const look = getLook({ pluginId: rootPluginId(root) });
      root.setAttribute(PLUGIN_UI_LOOK_ATTRIBUTE, look);
      return look;
    },
    setLook({ pluginId, look }) {
      assertPluginUiLook(look);
      const selector = pluginUiRootSelector(pluginId);
      looks.set(pluginId, look);
      document.querySelectorAll(selector).forEach(root => root.setAttribute(PLUGIN_UI_LOOK_ATTRIBUTE, look));
    },
    addSheet({ look, css }, scoping = {}) {
      const handle = loadSheet(document, scopePluginLookCss({ css, look }, scoping));
      sheets.add(handle);
      return () => {
        if (sheets.delete(handle)) handle.remove();
      };
    },
    destroy() {
      for (const handle of sheets) handle.remove();
      sheets.clear();
    },
  };
}

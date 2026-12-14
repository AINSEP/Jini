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
} from '../core/plugin-ui/layers.js';
import { scopePluginLookCss, scopePluginVendorCss } from '../core/plugin-ui/scope-css.js';

export interface PluginUiLookController {
  /** Stamp the stored look on a newly mounted root that carries `data-jini-plugin`. */
  applyTo(root: Element): PluginUiLook;
  /** Switch every mounted root of the plugin, and remember the look for roots mounted later. */
  setLook(required: { pluginId: string; look: PluginUiLook }): void;
  getLook(required: { pluginId: string }): PluginUiLook;
  /** Load a host sheet for one look. Returns a function that unloads it. */
  addSheet(required: { look: PluginUiSheetLook; css: string }, optional?: { pluginId?: string; source?: string }): () => void;
  /**
   * Load third-party CSS a plugin depends on into `jini-plugin.vendor`, scoped to that plugin's
   * roots. For CSS a library injects itself, pass its text here and remove the original element.
   */
  addVendorSheet(required: { pluginId: string; css: string }, optional?: { source?: string }): () => void;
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
 * @param optional.onLookChange Called after each `setLook`, so the host can save the choice.
 * @complexity O(r) per switch for r mounted roots of that plugin.
 */
export function createPluginUiLookController(
  required: { document: Document },
  optional: {
    looks?: Readonly<Record<string, PluginUiLook>>;
    defaultLook?: PluginUiLook;
    onLookChange?: (change: { pluginId: string; look: PluginUiLook }) => void;
  } = {},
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
  const track = (text: string) => {
    const handle = loadSheet(document, text);
    sheets.add(handle);
    return () => {
      if (sheets.delete(handle)) handle.remove();
    };
  };
  // Repeating the order statement is harmless. Layers are ordered where first named, so this only
  // helps when no earlier sheet named them; hosts still load plugin-layers.css first.
  track(PLUGIN_UI_LAYER_ORDER);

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
      optional.onLookChange?.({ pluginId, look });
    },
    addSheet: ({ look, css }, scoping = {}) => track(scopePluginLookCss({ css, look }, scoping)),
    addVendorSheet: ({ pluginId, css }, naming = {}) => track(scopePluginVendorCss({ css, pluginId }, naming)),
    destroy() {
      for (const handle of sheets) handle.remove();
      sheets.clear();
    },
  };
}

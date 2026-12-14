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

/** A fresh root from the trusted fragment reader and the CSS served by its asset reader. */
export interface PluginUiIsolateMount {
  mode: 'isolate';
  container: Element;
  root: Element;
  scopedCss: readonly string[];
}

export interface PluginUiLookController {
  /** Mount a trusted fragment behind an open style boundary. Dispose removes only this mount. */
  mount(required: PluginUiIsolateMount): () => void;
  /** Stamp the stored look on a newly mounted root that carries `data-jini-plugin`. */
  applyTo(root: Element): PluginUiLook;
  /** Switch every mounted root of the plugin, and remember the look for roots mounted later. */
  setLook(required: { pluginId: string; look: PluginUiLook }): void;
  getLook(required: { pluginId: string }): PluginUiLook;
  /** Load a host sheet for one look. Returns a function that unloads it. */
  addSheet(required: { look: PluginUiSheetLook; css: string }, optional?: { pluginId?: string; source?: string }): () => void;
  /**
   * Load third-party CSS a plugin depends on into `jini-plugin.vendor`, scoped to that plugin's
   * roots. For FullCalendar, adoptFullCalendarStyles tracks the original elements.
   */
  addVendorSheet(required: { pluginId: string; css: string }, optional?: { source?: string }): () => void;
  /** Unload sheets and isolated mounts. Light DOM root attributes stay in place. */
  destroy(): void;
}

interface SheetHandle {
  remove(): void;
}

type SheetTarget = Document | ShadowRoot;

function adoptingTarget(document: Document, target: SheetTarget): SheetTarget | undefined {
  const view = document.defaultView as (Window & { CSSStyleSheet?: typeof CSSStyleSheet }) | null;
  if (!Array.isArray(target.adoptedStyleSheets) || typeof view?.CSSStyleSheet?.prototype?.replaceSync !== 'function') return;
  return target;
}

// Constructed sheets are not inline <style> elements, so a host CSP without 'unsafe-inline' still
// accepts them. The <style> fallback covers realms without constructable stylesheets.
function loadSheet(document: Document, text: string, target: SheetTarget): SheetHandle {
  const adopting = adoptingTarget(document, target);
  if (adopting) {
    const sheet = new (document.defaultView as Window & { CSSStyleSheet: typeof CSSStyleSheet }).CSSStyleSheet();
    sheet.replaceSync(text);
    adopting.adoptedStyleSheets = [...adopting.adoptedStyleSheets, sheet];
    return { remove: () => { adopting.adoptedStyleSheets = adopting.adoptedStyleSheets.filter(item => item !== sheet); } };
  }
  const style = document.createElement('style');
  style.textContent = text;
  if ('head' in target) target.head.append(style);
  else target.append(style);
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

/** Each mounted tree owns its copies. A sheet added later must reach existing mounts too. */
function createSheetRegistry(document: Document) {
  const sheets = new Set<{ text: string; copies: Map<SheetTarget, SheetHandle> }>();
  const mounts = new Map<ShadowRoot, () => void>();

  function track(text: string) {
    const copies = new Map<SheetTarget, SheetHandle>();
    const entry = { text, copies };
    const unload = () => {
      sheets.delete(entry);
      for (const handle of copies.values()) handle.remove();
      copies.clear();
    };
    try {
      copies.set(document, loadSheet(document, text, document));
      for (const tree of mounts.keys()) copies.set(tree, loadSheet(document, text, tree));
      sheets.add(entry);
      return unload;
    } catch (error) {
      unload();
      throw error;
    }
  }

  function mount({ mode, container, root, scopedCss }: PluginUiIsolateMount) {
    if (mode !== 'isolate' || root.parentNode || root.ownerDocument !== document || container.ownerDocument !== document) {
      throw new PluginUiError('An isolate mount needs a detached root and a container in the controller document.');
    }
    const wrapper = document.createElement('div');
    const tree = wrapper.attachShadow({ mode: 'open' });
    const own: SheetHandle[] = [];
    const dispose = () => {
      if (!mounts.delete(tree)) return;
      for (const { copies } of sheets) {
        copies.get(tree)?.remove();
        copies.delete(tree);
      }
      for (const handle of own) handle.remove();
      if (root.parentNode === tree) root.remove();
      wrapper.remove();
    };
    mounts.set(tree, dispose);
    try {
      for (const { text, copies } of sheets) copies.set(tree, loadSheet(document, text, tree));
      for (const text of scopedCss) own.push(loadSheet(document, text, tree));
      tree.append(root);
      container.append(wrapper);
      return dispose;
    } catch (error) {
      dispose();
      throw error;
    }
  }

  return {
    track, mount,
    roots: () => mounts.keys(),
    destroy() {
      for (const dispose of mounts.values()) dispose();
      for (const { copies } of sheets) copies.get(document)?.remove();
      sheets.clear();
    },
  };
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
    selectorPrefix?: boolean;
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
  const sheets = createSheetRegistry(document);
  const { track } = sheets;
  const selectorPrefix = optional.selectorPrefix === true;
  // Repeating the order statement is harmless. Layers are ordered where first named, so this only
  // helps when no earlier sheet named them; hosts still load plugin-layers.css first.
  track(PLUGIN_UI_LAYER_ORDER);

  const getLook = ({ pluginId }: { pluginId: string }) => looks.get(pluginId) ?? defaultLook;
  return {
    getLook,
    mount(input) {
      const look = getLook({ pluginId: rootPluginId(input.root) });
      const dispose = sheets.mount(input);
      input.root.setAttribute(PLUGIN_UI_LOOK_ATTRIBUTE, look);
      return dispose;
    },
    applyTo(root) {
      const look = getLook({ pluginId: rootPluginId(root) });
      root.setAttribute(PLUGIN_UI_LOOK_ATTRIBUTE, look);
      return look;
    },
    setLook({ pluginId, look }) {
      assertPluginUiLook(look);
      const selector = pluginUiRootSelector(pluginId);
      looks.set(pluginId, look);
      const set = (root: Element) => root.setAttribute(PLUGIN_UI_LOOK_ATTRIBUTE, look);
      document.querySelectorAll(selector).forEach(set);
      for (const tree of sheets.roots()) tree.querySelectorAll(selector).forEach(set);
      optional.onLookChange?.({ pluginId, look });
    },
    addSheet: ({ look, css }, scoping = {}) => track(scopePluginLookCss({ css, look }, { ...scoping, selectorPrefix })),
    addVendorSheet: ({ pluginId, css }, naming = {}) => track(scopePluginVendorCss({ css, pluginId }, { ...naming, selectorPrefix })),
    destroy: sheets.destroy,
  };
}

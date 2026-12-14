/**
 * @file `@jini-ai/agent-plugins/plugin-ui`: the styling contract for plugin UI mounted in a host
 * page's light DOM. Plugin stylesheets are wrapped into `@layer jini-plugin` and scoped to
 * `[data-jini-plugin="<id>"]` roots; a per-root look (`own`, `match-host`, `own+overrides`, `custom`)
 * switches host-supplied sheets on and off at run time.
 */
export {
  PLUGIN_UI_LAYERS, PLUGIN_UI_LAYER_ORDER, PLUGIN_UI_ROOT_ATTRIBUTE, PLUGIN_UI_LOOK_ATTRIBUTE,
  PLUGIN_UI_LOOKS, PLUGIN_UI_LOOK_LAYERS, PLUGIN_UI_VENDOR_LAYER, PluginUiError, assertPluginUiId, assertPluginUiLook,
  isPluginUiLook, pluginUiRootSelector, type PluginUiLook, type PluginUiSheetLook,
} from '../core/plugin-ui/layers.js';
export { scopePluginCss, scopePluginLookCss, scopePluginVendorCss } from '../core/plugin-ui/scope-css.js';
export { type PluginLookPort } from '../core/plugin-ui/look-port.js';
export { createPluginUiLookController, type PluginUiLookController, type PluginUiIsolateMount } from './look-controller.js';
export { diagnoseHostCss, type HostCssFinding, type HostCssFindingKind } from './host-css-diagnostic.js';
export { PLUGIN_UI_HOST_TOKENS, hostTokenAliasesCss, type HostTokenAliases, type PluginUiHostToken } from './host-token-aliases.js';
export { hasCssScopeSupport } from './css-scope-support.js';
export { adoptFullCalendarStyles, type FullCalendarStyleAdoption } from './fullcalendar-styles.js';

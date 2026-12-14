/**
 * @file The canonical cascade-layer order for plugin UI mounted in a host page's light DOM.
 *
 * Layers later in the list win over earlier ones regardless of selector specificity:
 *   host-base   the host's bare element rules (`button {…}`, `input {…}`), so a plugin can restyle them
 *   jini-plugin every plugin's own stylesheet, wrapped by the plugin-UI loader in `@scope`
 *   host-match  host sheets that make a plugin look like the host (look `match-host`)
 *   overrides   tweaks on top of the plugin's own look (look `own+overrides`, or the host's own rules)
 *   custom      a full replacement look (look `custom`; the plugin's own sheet is switched off)
 *
 * Unlayered CSS beats every layer. A host rule left outside `@layer` still overrides plugin UI, so
 * hosts move their bare element rules into `@layer host-base`.
 *
 * `@jini-ai/agent-plugins` applies this order without depending on this package at run time; its
 * contract test compares the two copies so they cannot drift.
 */

/** Layer names in cascade order, lowest priority first. */
export const PLUGIN_UI_LAYERS = ['host-base', 'jini-plugin', 'host-match', 'overrides', 'custom'] as const;

export type PluginUiLayer = (typeof PLUGIN_UI_LAYERS)[number];

/** The `@layer` statement that fixes the order. It must reach the page before any other `@layer` rule. */
export const PLUGIN_UI_LAYER_ORDER = `@layer ${PLUGIN_UI_LAYERS.join(', ')};`;

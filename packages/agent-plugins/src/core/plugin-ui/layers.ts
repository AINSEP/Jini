/**
 * @file Names shared by the plugin-UI stylesheet scoper, the look controller and the look tool.
 *
 * The layer order is the canonical one exported by `@jini-ai/ui` (`PLUGIN_UI_LAYERS`). This package
 * keeps its own copy because the fragment and asset readers run on servers that do not install the
 * React UI package; `src/__tests__/plugin-ui-layers.contract.test.ts` fails if the copies drift.
 */

/**
 * Host rule: the host must declare this order first, before any other `@layer` mention in its CSS,
 * or a host layer named `overrides` sorts below `jini-plugin` and loses. See `plugin-layers.css` in `@jini-ai/ui`.
 */
export const PLUGIN_UI_LAYERS = ['host-base', 'jini-plugin', 'host-match', 'overrides', 'custom'] as const;
export const PLUGIN_UI_LAYER_ORDER = `@layer ${PLUGIN_UI_LAYERS.join(', ')};`;

/**
 * Sub-layer for third-party CSS a plugin depends on, such as styles a calendar library injects at
 * run time. The plugin's own rules sit directly in `jini-plugin`, which beats every sub-layer, so
 * the plugin restyles its vendor CSS without specificity fights.
 */
export const PLUGIN_UI_VENDOR_LAYER = 'jini-plugin.vendor';

/** The mount root attribute naming the plugin whose stylesheets apply inside it. */
export const PLUGIN_UI_ROOT_ATTRIBUTE = 'data-jini-plugin';
/** The mount root attribute naming the active look. A root without it uses `own`. */
export const PLUGIN_UI_LOOK_ATTRIBUTE = 'data-jini-look';

/**
 * `own`: the plugin's stylesheet alone. `match-host`: plus host-match sheets (host colours, fonts,
 * button and input shapes). `own+overrides`: plus override sheets. `custom`: the plugin's stylesheet is
 * switched off and custom sheets replace it.
 */
export const PLUGIN_UI_LOOKS = ['own', 'match-host', 'own+overrides', 'custom'] as const;
export type PluginUiLook = (typeof PLUGIN_UI_LOOKS)[number];
export type PluginUiSheetLook = Exclude<PluginUiLook, 'own'>;

/** The layer that holds sheets registered for each look. `own` has none. */
export const PLUGIN_UI_LOOK_LAYERS: Readonly<Record<PluginUiSheetLook, string>> = Object.freeze({
  'match-host': 'host-match',
  'own+overrides': 'overrides',
  custom: 'custom',
});

const pluginIdPattern = /^[A-Za-z0-9][A-Za-z0-9._@/-]{0,127}$/;

export class PluginUiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PluginUiError';
  }
}

/** Ids go into a quoted CSS attribute selector and an HTML attribute, so quotes and markup are refused. */
export function assertPluginUiId(pluginId: unknown): asserts pluginId is string {
  if (typeof pluginId === 'string' && pluginIdPattern.test(pluginId)) return;
  const shown = typeof pluginId === 'string' ? JSON.stringify(pluginId.slice(0, 40)) : typeof pluginId;
  throw new PluginUiError(
    `Plugin id ${shown} cannot name a plugin UI root: use 1 to 128 letters, digits, ".", "_", "-", "@" or "/", starting with a letter or digit.`,
  );
}

export function isPluginUiLook(look: unknown): look is PluginUiLook {
  return (PLUGIN_UI_LOOKS as readonly unknown[]).includes(look);
}

export function assertPluginUiLook(look: unknown): asserts look is PluginUiLook {
  if (isPluginUiLook(look)) return;
  throw new PluginUiError(`Unknown plugin UI look ${JSON.stringify(String(look).slice(0, 40))}: use one of ${PLUGIN_UI_LOOKS.join(', ')}.`);
}

/** `[data-jini-plugin="<id>"]`, or every plugin root when no id is given. */
export function pluginUiRootSelector(pluginId?: string): string {
  if (pluginId === undefined) return `[${PLUGIN_UI_ROOT_ATTRIBUTE}]`;
  assertPluginUiId(pluginId);
  return `[${PLUGIN_UI_ROOT_ATTRIBUTE}="${pluginId}"]`;
}

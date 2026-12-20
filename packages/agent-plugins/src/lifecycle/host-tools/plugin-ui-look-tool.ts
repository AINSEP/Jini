import { hostToolDiscovery } from './discovery-metadata.js';
import { defineTool, arg, type ToolMetadataById } from '@jini-ai/core';
/**
 * @file `plugin_ui_set_look`: lets the agent switch how a plugin's UI looks in the host page.
 *
 * The tool only validates the request and hands it to the host. The host stores the choice in its
 * own settings and forwards it to open pages, where `createPluginUiLookController().setLook` from
 * `@jini-ai/agent-plugins/plugin-ui` restyles the mounted roots without a reload.
 */
import { requireInputRecord, ToolInputError, type AgentToolDefinition, type AgentToolSideEffect, type ToolHandler } from '@jini-ai/core';
import { PLUGIN_UI_LOOKS, PluginUiError, assertPluginUiId, isPluginUiLook, type PluginUiLook } from '../../core/plugin-ui/layers.js';
import type { PluginLookPort } from '../../core/plugin-ui/look-port.js';

export const PLUGIN_UI_SET_LOOK = 'plugin_ui_set_look';

/** The host persists and broadcasts the look. It refuses an unknown plugin by throwing. */
export type SetPluginUiLook = (
  required: { pluginId: string; look: PluginUiLook },
  optional: { principalId: string; signal: AbortSignal },
) => Promise<void> | void;

/** Either the bare `setLook` callback or a host look port that owns persistence. */
export type PluginUiLookHandlerSources = { setLook: SetPluginUiLook } | { port: PluginLookPort };
export type { PluginLookPort };

/** The look tool's catalog entry; the host names the permission a look change needs.
 * @complexity O(1). */
export function pluginUiLookToolCatalog(required: { readonly permission: string }, optional: { readonly metadata?: ToolMetadataById } = {}): AgentToolDefinition[] {
  return [defineTool({
    name: PLUGIN_UI_SET_LOOK,
    purpose: "Switch how an installed plugin's UI is styled in the host app.",
    description: `Switches the visual appearance layer used for an installed plugin's UI in the host app without reloading open pages.
Use when: The user wants an installed plugin's screens to switch between its own style, the host app's theme, its own style with saved overrides, or a saved custom stylesheet.
Don't use when: You want to install or update a plugin (use agent_plugins_install or agent_plugins_update instead), inspect plugin guidance (use load_agent_plugin instead), or author/edit the plugin's custom stylesheet rules themselves.
Arguments: pluginId (required 1-128 char installed plugin ID matching /^[A-Za-z0-9][A-Za-z0-9._@/-]{0,127}$/) and look (required: "own" for the plugin's own stylesheet, "match-host" to match the app's colors/fonts/controls, "own+overrides" for the plugin's style plus saved tweaks, or "custom" to replace it with saved custom sheets).
Returns: { changed: true, pluginId, look } after the host saves and broadcasts the choice, or { changed: false, reason: "abandoned" } if the request signal was already aborted.
Side effects: Persists the plugin's appearance preference in host settings and broadcasts it to open pages to restyle mounted roots. Does not modify plugin files or edit stylesheet contents.
Fails when: Input is not an object, contains unexpected fields, has an invalid pluginId (PluginUiError wrapped as ToolInputError), or has an invalid look value (ToolInputError), or when the host refuses an unknown plugin or unauthorized caller.`,
    metadata: hostToolDiscovery(PLUGIN_UI_SET_LOOK, { title: "Change plugin appearance", search: { keywords: "theme look appearance design style colors fonts match app plugin", queries: ["Make the calendar match the app’s theme.", "Switch this plugin back to its original style.", "Use my saved custom look for this plugin."] } }, optional.metadata),
    sideEffects: 'mutates-durable-state',
    authorization: { permission: required.permission },
    inputExample: { pluginId: 'calendar', look: 'match-host' },
    usageNotes: 'Use own for the plugin\'s design, match-host for the app\'s colours, fonts and controls, own+overrides for the plugin\'s design with saved tweaks, or custom for the saved custom design.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['pluginId', 'look'],
      properties: { pluginId: arg.string({ description: 'ID of the installed plugin.' }, { minLength: 1, maxLength: 128 }), look: arg.enum({ description: 'Choose its own style, the app’s style, its own style with saved tweaks, or the saved custom style.', values: PLUGIN_UI_LOOKS }) },
    },
  })];
}

export const pluginUiLookRisk: ReadonlyMap<string, AgentToolSideEffect> = new Map<string, AgentToolSideEffect>([[PLUGIN_UI_SET_LOOK, 'mutates-durable-state']]);

function readRequest(input: unknown): { pluginId: string; look: PluginUiLook } {
  const record = requireInputRecord({ input });
  const extra = Object.keys(record).find(key => key !== 'pluginId' && key !== 'look');
  if (extra) throw new ToolInputError({ message: `Unexpected ${PLUGIN_UI_SET_LOOK} field "${extra.slice(0, 40)}": send only pluginId and look.` });
  const { pluginId, look } = record;
  try {
    assertPluginUiId(pluginId);
  } catch (error) {
    if (error instanceof PluginUiError) throw new ToolInputError({ message: error.message });
    throw error;
  }
  if (!isPluginUiLook(look)) throw new ToolInputError({ message: `look must be one of ${PLUGIN_UI_LOOKS.join(', ')}.` });
  return { pluginId, look };
}

function resolveSetLook(required: PluginUiLookHandlerSources): SetPluginUiLook {
  const port = 'port' in required ? required.port : undefined;
  const setLook = 'setLook' in required ? required.setLook : undefined;
  if (port && setLook) throw new PluginUiError('pluginUiLookHandler takes setLook or port, not both.');
  if (port) return (request, scope) => port.set(request, scope);
  if (setLook) return setLook.bind(required);
  throw new PluginUiError('pluginUiLookHandler needs setLook or port.');
}

/**
 * The look tool handler. Authorization and confirmation run in the tool gate as for any other
 * durable-state tool; this handler only validates input and calls the host.
 *
 * Pass `{ port }` instead of `{ setLook }` when the host owns persistence through `PluginLookPort`;
 * the request and the principal scope are the same either way.
 * @complexity O(1) plus the host's setLook or port.set.
 */
export function pluginUiLookHandler(required: PluginUiLookHandlerSources, _optional: Record<string, never> = {}): ToolHandler {
  const setLook = resolveSetLook(required);
  return async (ctx) => {
    const request = readRequest(ctx.input);
    if (ctx.signal.aborted) return { changed: false, reason: 'abandoned' };
    await setLook(request, { principalId: ctx.principal.id, signal: ctx.signal });
    return { changed: true, ...request };
  };
}

/**
 * @file `plugin_ui_set_look`: lets the agent switch how a plugin's UI looks in the host page.
 *
 * The tool only validates the request and hands it to the host. The host stores the choice in its
 * own settings and forwards it to open pages, where `createPluginUiLookController().setLook` from
 * `@jini-ai/agent-plugins/plugin-ui` restyles the mounted roots without a reload.
 */
import { requireInputRecord, ToolInputError, type AgentToolDefinition, type AgentToolSideEffect, type ToolHandler } from '@jini-ai/core';
import { PLUGIN_UI_LOOKS, PluginUiError, assertPluginUiId, isPluginUiLook, type PluginUiLook } from '../../core/plugin-ui/layers.js';

export const PLUGIN_UI_SET_LOOK = 'plugin_ui_set_look';

/** The host persists and broadcasts the look. It refuses an unknown plugin by throwing. */
export type SetPluginUiLook = (
  required: { pluginId: string; look: PluginUiLook },
  optional: { principalId: string; signal: AbortSignal },
) => Promise<void> | void;

/** The look tool's catalog entry; the host names the permission a look change needs.
 * @complexity O(1). */
export function pluginUiLookToolCatalog(required: { readonly permission: string }, _optional: Record<string, never> = {}): AgentToolDefinition[] {
  return [{
    name: PLUGIN_UI_SET_LOOK,
    description: 'Change how an installed Agent Plugin\'s UI looks in this app: its own look, matching the app, its own look with the saved tweaks, or the saved custom look.',
    sideEffects: 'mutates-durable-state',
    authorization: { permission: required.permission },
    inputExample: { pluginId: 'calendar', look: 'match-host' },
    usageNotes: 'Use own for the plugin\'s design, match-host for the app\'s colours, fonts and controls, own+overrides for the plugin\'s design with saved tweaks, or custom for the saved custom design.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['pluginId', 'look'],
      properties: { pluginId: { type: 'string', minLength: 1, maxLength: 128 }, look: { type: 'string', enum: [...PLUGIN_UI_LOOKS] } },
    },
  }];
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

/**
 * The look tool handler. Authorization and confirmation run in the tool gate as for any other
 * durable-state tool; this handler only validates input and calls the host.
 * @complexity O(1) plus the host's setLook.
 */
export function pluginUiLookHandler(required: { setLook: SetPluginUiLook }, _optional: Record<string, never> = {}): ToolHandler {
  return async (ctx) => {
    const request = readRequest(ctx.input);
    if (ctx.signal.aborted) return { changed: false, reason: 'abandoned' };
    await required.setLook(request, { principalId: ctx.principal.id, signal: ctx.signal });
    return { changed: true, ...request };
  };
}

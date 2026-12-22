/**
 * @file The tool ids a plugin scope takes out of a listing. The call gate already refuses them; a host
 * that lists, searches or describes tools for one scope leaves these out as well, through the catalog
 * hook it already has. It adds no catalog of its own.
 */
import { createConsoleLogger, type Logger } from '@jini-ai/core/primitives';
import { readScopeOffPlugins, type ScopeActivationReads } from './scope.js';

export interface ScopeHiddenToolsRequired {
  readonly activations: ScopeActivationReads;
  readonly workspaceRoot: string;
  readonly pluginScope: string | undefined;
  /** Skill tool sources (`loadInstalledAgentPluginToolSources`); each one's memory tools go with it. */
  readonly sources?: readonly { readonly id: string; readonly pluginId: string }[] | undefined;
  /** Registry descriptors; a federated MCP tool names its plugin in `metadata.mcpSource.pluginId`. */
  readonly descriptors?: readonly { readonly id: string; readonly metadata?: unknown }[] | undefined;
  /** Any other plugin-owned tool, such as contribution and executable tools. */
  readonly owned?: readonly { readonly toolId: string; readonly pluginId: string }[] | undefined;
}

function mcpPluginId({ metadata }: { readonly metadata: unknown }): string | undefined {
  const pluginId = (metadata as { mcpSource?: { pluginId?: unknown } } | undefined)?.mcpSource?.pluginId;
  return typeof pluginId === 'string' ? pluginId : undefined;
}

function pluginOwnedTools({ sources = [], descriptors = [], owned = [] }: ScopeHiddenToolsRequired) {
  return [
    ...sources.flatMap(({ id, pluginId }) => [id, `${id}__memory_read`, `${id}__memory_write`].map(toolId => ({ toolId, pluginId }))),
    ...descriptors.flatMap(({ id, metadata }) => {
      const pluginId = mcpPluginId({ metadata });
      return pluginId === undefined ? [] : [{ toolId: id, pluginId }];
    }),
    ...owned,
  ];
}

/**
 * @returns The ids to hide; empty when there is no scope. If the scope record cannot be read, every
 * plugin-owned id given, with a logged warning: unreadable is never "nothing is off".
 * @complexity One record read plus O(n) in the tools given.
 */
export async function listToolIdsHiddenForScope(
  required: ScopeHiddenToolsRequired,
  { logger }: { readonly logger?: Pick<Logger, 'warn'> | undefined } = {},
): Promise<ReadonlySet<string>> {
  const { activations, workspaceRoot, pluginScope } = required;
  if (pluginScope === undefined) return new Set();
  const tools = pluginOwnedTools(required);
  try {
    const off = await readScopeOffPlugins({ activations, workspaceRoot, pluginScope });
    return new Set(tools.filter(({ pluginId }) => off.has(pluginId)).map(({ toolId }) => toolId));
  } catch (error) {
    (logger ?? createConsoleLogger({ prefix: '[agent-plugins]' })).warn({ message: 'Every plugin tool is hidden for this scope: the scope record could not be read.' }, { error });
    return new Set(tools.map(({ toolId }) => toolId));
  }
}

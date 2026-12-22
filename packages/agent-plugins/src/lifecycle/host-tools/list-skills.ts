import type { AgentPluginHostToolPorts } from './ports.js';
import { loadInstalledAgentPluginToolSources } from './skill-tool.js';

/** One skill of an installed, active plugin, ready to list. */
export interface InstalledAgentPluginSkill {
  /** `<pluginId>/<name>`: two plugins can ship a skill of the same name. */
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly pluginId: string;
}

/**
 * The skills inside the workspace's active plugins, as data for a host's own screen. A plugin the
 * tool loader refuses (and reports) is missing here too.
 */
export async function listInstalledAgentPluginSkills(
  { workspaceId, ports }: { workspaceId: string; ports: AgentPluginHostToolPorts },
  _optional: Record<string, never> = {},
): Promise<readonly InstalledAgentPluginSkill[]> {
  const sources = await loadInstalledAgentPluginToolSources({ workspaceId, ports });
  return sources.flatMap(({ pluginId, skills }) =>
    skills.map(({ name, summary }) => ({ id: `${pluginId}/${name}`, name, description: summary, pluginId })));
}

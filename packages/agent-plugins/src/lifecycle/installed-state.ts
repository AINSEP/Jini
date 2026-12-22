/** What a host asks often: which plugins are on, and whether anything changed since it last asked. */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createActivationModule, ACTIVATIONS_FILENAME, type AgentPluginActivationVerdict } from './activation.js';
import { createBundledDigestsModule, BUNDLED_DIGESTS_FILENAME } from './bundled-digests.js';
import { isPluginFolderName } from './installed-package-roots.js';
import { createResolveAgentPluginRefsModule } from './resolve-agent-plugin-refs.js';
import type { AgentPluginLifecyclePorts } from './ports.js';
import type { InstalledAgentPlugin } from '@jini-ai/core/contracts/site/agent-plugins-lifecycle';

export interface InstalledAgentPluginState {
  readonly plugin: InstalledAgentPlugin;
  /** `active` is on. `undetermined` (an unreadable record) is not. */
  readonly verdict: AgentPluginActivationVerdict;
}

function buildModule(ports: AgentPluginLifecyclePorts) {
  const stat = ports.filesystem.stat.bind(ports.filesystem);
  const readdir = ports.filesystem.readdir.bind(ports.filesystem);
  const { resolveAgentPluginActivation, resolveAgentPluginActivations } = createActivationModule(ports);
  const { readBundledAgentPluginDigests } = createBundledDigestsModule(ports);
  const { listInstalledPlugins } = createResolveAgentPluginRefsModule(ports);

  /** Every installed plugin (the shipped revision of a bundled one) with its on/off verdict, from one
   * listing and one read of the activation record. */
  async function listInstalledAgentPluginsWithState({ workspaceRoot }: { readonly workspaceRoot: string }): Promise<readonly InstalledAgentPluginState[]> {
    const bundled = await readBundledAgentPluginDigests(workspaceRoot);
    const installed = await listInstalledPlugins(workspaceRoot, { bundled });
    const verdictOf = await resolveAgentPluginActivations(workspaceRoot);
    return installed.map(plugin => ({ plugin, verdict: verdictOf(plugin.pluginId) }));
  }

  /** Reads only the activation record: an id with no record is on whether or not it is installed,
   * and an unreadable record is off. */
  async function isAgentPluginEnabled({ workspaceRoot, pluginId }: { readonly workspaceRoot: string; readonly pluginId: string }): Promise<boolean> {
    return (await resolveAgentPluginActivation(workspaceRoot, pluginId)).verdict === 'active';
  }

  /** `undefined` for a path that does not exist; any other fault propagates. */
  async function stampOf(target: string): Promise<string | undefined> {
    try {
      const entry = await stat(target);
      return [entry.ino, entry.size, entry.mtimeMs, entry.ctimeMs].join(':');
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
  }

  async function pluginFolders(workspaceRoot: string): Promise<readonly string[]> {
    try {
      const folders = await readdir(workspaceRoot, { withFileTypes: true });
      return folders.filter(folder => folder.isDirectory() && isPluginFolderName(folder.name)).map(folder => folder.name).sort();
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
  }

  /** An opaque value that changes when a plugin is installed, updated, removed, switched or
   * re-shipped, by this process or another: equal values mean nothing to refresh. It comes from
   * file stats alone (one directory read, one stat per plugin and two for the records), so a file
   * edited in place inside an installed package does not change it. */
  async function readAgentPluginsRevision({ workspaceRoot }: { readonly workspaceRoot: string }): Promise<string> {
    const lines: string[] = [];
    for (const name of [ACTIVATIONS_FILENAME, BUNDLED_DIGESTS_FILENAME]) {
      lines.push(`${name} ${await stampOf(path.join(workspaceRoot, name))}`);
    }
    for (const pluginId of await pluginFolders(workspaceRoot)) {
      const stamp = await stampOf(path.join(workspaceRoot, pluginId, 'package', 'sha256'));
      if (stamp !== undefined) lines.push(`${pluginId} ${stamp}`);
    }
    return createHash('sha256').update(lines.join('\n')).digest('hex');
  }

  return { listInstalledAgentPluginsWithState, isAgentPluginEnabled, readAgentPluginsRevision };
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}

const instances = new WeakMap<AgentPluginLifecyclePorts, ReturnType<typeof buildModule>>();
/** Internal composition; one instance per injected host context. */
export function createInstalledStateModule(ports: AgentPluginLifecyclePorts, _optional: Record<string, never> = {}) {
  let instance = instances.get(ports);
  if (!instance) { instance = buildModule(ports); instances.set(ports, instance); }
  return instance;
}

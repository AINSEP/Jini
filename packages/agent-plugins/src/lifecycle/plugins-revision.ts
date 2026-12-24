/** One value that tells a host whether anything about its installed plugins or skills changed. */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { ACTIVATIONS_FILENAME } from './activation.js';
import { BUNDLED_DIGESTS_FILENAME } from './bundled-digests.js';
import { isPluginFolderName } from './installed-package-roots.js';
import type { AgentPluginLifecyclePorts } from './ports.js';
import { SCOPE_ACTIVATIONS_FILENAME } from './scope-activation.js';

interface FolderEntry { readonly name: string; isDirectory(): boolean; isFile(): boolean }

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}

/** Internal: the revision read behind `readAgentPluginsRevision`. */
export function createPluginsRevisionReader(ports: Pick<AgentPluginLifecyclePorts, 'filesystem'>) {
  const stat = ports.filesystem.stat.bind(ports.filesystem);
  const readdir = ports.filesystem.readdir.bind(ports.filesystem);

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

  async function namesIn(directory: string, accept: (entry: FolderEntry) => boolean): Promise<readonly string[]> {
    try {
      const entries = await readdir(directory, { withFileTypes: true });
      return entries.filter(accept).map(entry => entry.name).sort();
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
  }

  async function pluginLines(workspaceRoot: string): Promise<string[]> {
    const lines: string[] = [];
    for (const name of [ACTIVATIONS_FILENAME, SCOPE_ACTIVATIONS_FILENAME, BUNDLED_DIGESTS_FILENAME]) {
      lines.push(`${name} ${await stampOf(path.join(workspaceRoot, name))}`);
    }
    for (const pluginId of await namesIn(workspaceRoot, entry => entry.isDirectory() && isPluginFolderName(entry.name))) {
      const stamp = await stampOf(path.join(workspaceRoot, pluginId, 'package', 'sha256'));
      if (stamp !== undefined) lines.push(`${pluginId} ${stamp}`);
    }
    return lines;
  }

  /** One skill folder and the files at its top, where its instructions and on/off record are. */
  async function skillFolderLines(label: string, folder: string): Promise<string[]> {
    const lines = [`${label} ${await stampOf(folder)}`];
    for (const file of await namesIn(folder, entry => entry.isFile())) {
      lines.push(`${label}/${file} ${await stampOf(path.join(folder, file))}`);
    }
    return lines;
  }

  async function skillLines(skillRoots: readonly string[]): Promise<string[]> {
    const lines: string[] = [];
    for (const [index, root] of skillRoots.entries()) {
      for (const name of await namesIn(root, entry => entry.isDirectory() && !entry.name.startsWith('.'))) {
        lines.push(...await skillFolderLines(`skills:${index}/${name}`, path.join(root, name)));
      }
    }
    return lines;
  }

  /** An opaque value: equal values mean nothing to refresh. It moves when a plugin is installed,
   * updated, removed, switched (for the workspace or for one scope) or re-shipped, and, for each
   * folder of installed skills passed in `skillRoots`, when a skill there is installed, removed, switched or has a top-level file
   * changed. It is computed from the disk on every call, so writes by another process or by hand
   * count too. It comes from file stats alone, so it does not move for a file edited in place
   * deeper inside a package or skill, nor for a switch kept in a host's own store. */
  return async function readAgentPluginsRevision(
    { workspaceRoot }: { readonly workspaceRoot: string },
    { skillRoots = [] }: { readonly skillRoots?: readonly string[] | undefined } = {},
  ): Promise<string> {
    const lines = [...await pluginLines(workspaceRoot), ...await skillLines(skillRoots)];
    return createHash('sha256').update(lines.join('\n')).digest('hex');
  };
}

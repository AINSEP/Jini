/**
 * @module config-directories
 * Where OpenCode looks for settings, and the agents written there as Markdown files.
 */
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';

const AGENT_DIRECTORIES = ['agent', 'agents', 'mode', 'modes'] as const;

/** An agent written as a Markdown file is named by its path below the agent directory. */
export interface OpenCodeAgentFile {
  readonly name: string;
  readonly path: string;
}

/** The directories from the filesystem root down to `cwd`, so nearer settings come later. */
export function lineage(cwd: string): string[] {
  const parent = dirname(cwd);
  return parent === cwd ? [cwd] : [...lineage(parent), cwd];
}

/** The folders OpenCode reads settings files from, lowest precedence first. Without `cwd`, none of a project's. */
export function configDirectories(env: NodeJS.ProcessEnv, cwd: string | undefined): string[] {
  const home = env.HOME || env.USERPROFILE || homedir();
  const project = !cwd || ['true', '1'].includes(env.OPENCODE_DISABLE_PROJECT_CONFIG?.toLowerCase() ?? '')
    ? [] : lineage(cwd).map(directory => join(directory, '.opencode'));
  return [join(env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode'), ...project, join(home, '.opencode'),
    ...(env.OPENCODE_CONFIG_DIR ? [env.OPENCODE_CONFIG_DIR] : [])];
}

async function filesIn(root: string): Promise<OpenCodeAgentFile[]> {
  try {
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    return entries.filter(entry => !entry.isDirectory() && entry.name.endsWith('.md')).map(entry => {
      const path = join(entry.parentPath, entry.name);
      return { name: relative(root, path).split(sep).join('/').slice(0, -'.md'.length), path };
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    throw error;
  }
}

/** Every Markdown agent file, lowest precedence first. A directory that can not be read throws. */
export async function agentFiles(env: NodeJS.ProcessEnv, cwd: string | undefined): Promise<OpenCodeAgentFile[]> {
  const found = await Promise.all(configDirectories(env, cwd)
    .flatMap(directory => AGENT_DIRECTORIES.map(name => filesIn(join(directory, name)))));
  return found.flat();
}

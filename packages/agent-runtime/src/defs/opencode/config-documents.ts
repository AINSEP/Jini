import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseSettingsJson } from '../../model-discovery-config-types.js';
import { lineage } from './config-directories.js';

type Document = Record<string, unknown>;
type ReadText = (path: string) => Promise<string>;

const documentsIn = (dir: string) => [join(dir, 'opencode.json'), join(dir, 'opencode.jsonc')];

function projectPaths(env: NodeJS.ProcessEnv, cwd: string | undefined): string[] {
  if (!cwd || ['true', '1'].includes(env.OPENCODE_DISABLE_PROJECT_CONFIG?.toLowerCase() ?? '')) return [];
  return lineage(cwd).flatMap(dir => [...documentsIn(dir), ...documentsIn(join(dir, '.opencode'))]);
}

/** The config files OpenCode reads below the inline document, lowest precedence first. */
export function configPaths(env: NodeJS.ProcessEnv, cwd: string | undefined): string[] {
  const home = env.HOME || env.USERPROFILE || homedir();
  const global = join(env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode');
  return [
    join(global, 'config.json'), ...documentsIn(global),
    ...(env.OPENCODE_CONFIG ? [env.OPENCODE_CONFIG] : []),
    ...projectPaths(env, cwd),
    ...documentsIn(join(home, '.opencode')),
    ...(env.OPENCODE_CONFIG_DIR ? documentsIn(env.OPENCODE_CONFIG_DIR) : []),
  ];
}

/** An absent or empty source has no rules. One that can not be understood returns undefined. */
export function parseDocument(raw: string | undefined): Document | undefined {
  if (!raw?.trim()) return {};
  return parseSettingsJson({ raw }) ?? undefined;
}

export async function readDocument(path: string, read: ReadText): Promise<Document | undefined> {
  try {
    return parseDocument(await read(path));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? {} : undefined;
  }
}

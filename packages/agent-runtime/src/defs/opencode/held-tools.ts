/**
 * @module held-tools
 * Keeps OpenCode's shell and file-edit tools denied until the delete approval hook has loaded. The
 * deny rules use keys of their own that match those tool names, so no rule of the host or the person
 * is replaced; the hook's plugin removes exactly these keys and leaves every other rule as it was.
 * The last matching rule wins, and an agent's own rules come after the global ones, so each
 * configured agent is held too.
 */
import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { parseSettingsJson } from '../../model-discovery-config-types.js';
import { OPENCODE_CONFIG_ENV } from './constants.js';
import { configPaths, lineage, readDocument } from './personal-approval.js';

/** OpenCode matches `*` in a rule's key, so these match `bash`, `shell` and `edit` (which also covers
 * writes and patches) without being a key a person writes. */
const HELD_KEYS = ['b**a**s**h', 's**h**e**l**l', 'e**d**i**t'] as const;
const PERMISSION_ENV = 'OPENCODE_PERMISSION';
const BUILT_IN_AGENTS = ['build', 'plan', 'general', 'explore'] as const;
const AGENT_DIRECTORIES = ['agent', 'agents', 'mode', 'modes'] as const;

type Document = Record<string, unknown>;

const record = (value: unknown): Document => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Document : {};

function held(permission: unknown): Document {
  const rules = typeof permission === 'string' ? { '*': permission } : record(permission);
  return { ...rules, ...Object.fromEntries(HELD_KEYS.map(key => [key, 'deny'])) };
}

function release(permission: unknown): void {
  const rules = record(permission);
  for (const key of HELD_KEYS) delete rules[key];
}

/** Removes the held rules from OpenCode's loaded configuration, in place. */
export function releaseHeldTools(config: unknown): void {
  const document = record(config);
  release(document.permission);
  for (const group of [document.agent, document.mode]) {
    for (const agent of Object.values(record(group))) release(record(agent).permission);
  }
}

function configDirectories(env: NodeJS.ProcessEnv, cwd: string | undefined): string[] {
  const home = env.HOME || env.USERPROFILE || homedir();
  const project = !cwd || ['true', '1'].includes(env.OPENCODE_DISABLE_PROJECT_CONFIG?.toLowerCase() ?? '')
    ? [] : lineage(cwd).map(directory => join(directory, '.opencode'));
  return [join(env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode'), ...project, join(home, '.opencode'),
    ...(env.OPENCODE_CONFIG_DIR ? [env.OPENCODE_CONFIG_DIR] : [])];
}

/** An agent written as a Markdown file is named by its path below the agent directory. */
async function markdownAgents(root: string): Promise<string[]> {
  try {
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    return entries.filter(entry => !entry.isDirectory() && entry.name.endsWith('.md'))
      .map(entry => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/').slice(0, -'.md'.length));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return [];
    throw error;
  }
}

/** Every agent whose own rules could come after the global ones. A source that can not be read or
 * understood throws: an agent missed here would not be held. */
async function agentNames(env: NodeJS.ProcessEnv, cwd: string | undefined): Promise<string[]> {
  const documents = await Promise.all(configPaths(env, cwd).map(path => readDocument(path, file => readFile(file, 'utf8'))));
  if (documents.includes(undefined)) throw new Error('An OpenCode configuration file can not be read');
  const configured = (documents as Document[]).flatMap(document => [document.agent, document.mode].flatMap(group => Object.keys(record(group))));
  const written = await Promise.all(configDirectories(env, cwd)
    .flatMap(directory => AGENT_DIRECTORIES.map(name => markdownAgents(join(directory, name)))));
  return [...new Set([...BUILT_IN_AGENTS, ...configured, ...written.flat()])];
}

/** The environment's own permission variable is applied after the config documents, so it is held too. */
function heldPermissionVariable(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const raw = env[PERMISSION_ENV];
  if (!raw) return {};
  const rules = parseSettingsJson({ raw });
  if (!rules) throw new Error(`${PERMISSION_ENV} can not be understood`);
  return { [PERMISSION_ENV]: JSON.stringify(held(rules)) };
}

/** `env` with the shell and file-edit tools denied in OpenCode's inline configuration. */
export async function holdNativeTools({ env, cwd }: { env: NodeJS.ProcessEnv; cwd: string | undefined }): Promise<NodeJS.ProcessEnv> {
  const config = record(parseSettingsJson({ raw: env[OPENCODE_CONFIG_ENV] || '{}' }));
  const agents = { ...record(config.agent) };
  for (const name of await agentNames(env, cwd)) {
    agents[name] = { ...record(agents[name]), permission: held(record(agents[name]).permission) };
  }
  return { ...env, ...heldPermissionVariable(env),
    [OPENCODE_CONFIG_ENV]: JSON.stringify({ ...config, permission: held(config.permission), agent: agents }) };
}

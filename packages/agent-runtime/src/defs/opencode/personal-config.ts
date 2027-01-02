/**
 * @module personal-config
 * Brings the part of the person's own OpenCode configuration that a run asked for into its private
 * config home: their MCP servers for `userMcp`, their settings for `userSettings`.
 *
 * It is written as a file in that home, below the inline document, so the host's providers and
 * permissions still decide. Permission rules are left out at every level, and so is what could change
 * them or the host's choice of provider: plugins run inside OpenCode, and provider entries can carry
 * keys the host did not pass on. Sign-ins stay out too: a copied refresh token would end the original.
 */
import { channel } from 'node:diagnostics_channel';
import { copyFile, lstat, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml, YAMLParseError } from 'yaml';
import { errorCodeOf } from '@jini-ai/core/primitives';
import type { AgentConfigHomePolicy, NativeToolPolicyInput, RuntimeEnv } from '@jini-ai/core/contracts/agents';
import { agentFiles, type OpenCodeAgentFile } from './config-directories.js';
import { configPaths, readDocument } from './config-documents.js';

type Document = Record<string, unknown>;

const isRecord = (value: unknown): value is Document => value !== null && typeof value === 'object' && !Array.isArray(value);
const record = (value: unknown): Document => isRecord(value) ? value : {};
const without = (source: Document, names: readonly string[]): Document =>
  Object.fromEntries(Object.entries(source).filter(([key]) => !names.includes(key)));

/** `tools` is the older form of `permission`. */
const PERMISSION_KEYS = ['permission', 'tools'] as const;
const NOT_SETTINGS = [...PERMISSION_KEYS, 'mcp', 'plugin', 'provider', 'enabled_providers', 'disabled_providers'] as const;
const AGENT_GROUPS = ['agent', 'mode'] as const;
/** Folders and the rules file OpenCode reads beside its settings. */
const SETTINGS_FOLDERS = ['command', 'commands', 'skill', 'skills', 'themes'] as const;
const RULES_FILE = 'AGENTS.md';
/** OpenCode allows every tool under this prefix, for the host's own server. */
const HOST_TOOL_PREFIX = 'jini_';

/** Which parts this run stated on. A master switch off means none. */
function wanted({ nativeToolAccess, nativeCapabilities }: NativeToolPolicyInput): { servers: boolean; settings: boolean } {
  const allowed = nativeToolAccess !== false;
  return { servers: allowed && nativeCapabilities?.userMcp === true, settings: allowed && nativeCapabilities?.userSettings === true };
}

/** Says that a file or folder was passed over. Only its own name and the system's code: its path and
 * its text are the person's. */
function passedOver(path: string, error?: unknown): void {
  const code = errorCodeOf({ error });
  channel('jini.opencode.config').publish({ reason: 'Part of the personal OpenCode configuration could not be read, so this run goes on without it.',
    file: basename(path), ...(code === null ? {} : { code }) });
}

/** `{file:…}` names a file beside the configuration it is written in, which is no longer where it is read. */
function withFilePaths(value: unknown, { folder, home }: { folder: string; home: string }): unknown {
  if (typeof value === 'string') {
    return value.replace(/\{file:([^}]+)\}/g, (_match, path: string) => `{file:${personPath(path.trim(), { folder, home })}}`);
  }
  if (Array.isArray(value)) return value.map(item => withFilePaths(item, { folder, home }));
  return isRecord(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withFilePaths(item, { folder, home })])) : value;
}

function personPath(path: string, { folder, home }: { folder: string; home: string }): string {
  if (path.startsWith('~/')) return join(home, path.slice(2));
  return isAbsolute(path) ? path : resolve(folder, path);
}

/** Merges as OpenCode does: objects by key, instructions added together, anything else replaced. */
function merged(base: Document, next: Document): Document {
  const result = { ...base };
  for (const [key, value] of Object.entries(next)) {
    const earlier = result[key];
    if (key === 'instructions' && Array.isArray(earlier) && Array.isArray(value)) result[key] = [...new Set([...earlier, ...value])];
    else result[key] = isRecord(earlier) && isRecord(value) ? merged(earlier, value) : value;
  }
  return result;
}

/** The person's own files, lowest precedence first. A private home reads no project configuration. */
async function personalDocument(env: RuntimeEnv, home: string): Promise<Document> {
  const documents = await Promise.all(configPaths(env, undefined).map(async path => {
    const document = await readDocument(path, file => readFile(file, 'utf8'));
    if (!document) passedOver(path);
    return record(withFilePaths(document ?? {}, { folder: dirname(path), home }));
  }));
  return documents.reduce(merged, {});
}

/** A local server is the person's own program, so it gets their folders back, not the private ones. */
function personalServer(server: unknown, { env, home }: { env: RuntimeEnv; home: string }): unknown {
  if (!isRecord(server) || server.type !== 'local') return server;
  const folders = {
    HOME: home, USERPROFILE: env.USERPROFILE || home,
    XDG_CONFIG_HOME: env.XDG_CONFIG_HOME || join(home, '.config'), XDG_CACHE_HOME: env.XDG_CACHE_HOME || join(home, '.cache'),
    XDG_DATA_HOME: env.XDG_DATA_HOME || join(home, '.local/share'), XDG_STATE_HOME: env.XDG_STATE_HOME || join(home, '.local/state'),
  };
  return { ...server, environment: { ...folders, ...record(server.environment) } };
}

function personalServers(mcp: unknown, person: { env: RuntimeEnv; home: string }): Document {
  const own = Object.entries(record(mcp)).filter(([name]) => !`${name.replace(/[^a-zA-Z0-9_-]/g, '_')}_`.startsWith(HOST_TOOL_PREFIX));
  return Object.fromEntries(own.map(([name, server]) => [name, personalServer(server, person)]));
}

/** A model of a provider the host did not admit can not run here, so the run's own model stands in. */
function withAdmittedModels(source: Document, providers: Readonly<Record<string, unknown>>): Document {
  const refused = ['model', 'small_model'].filter(key => {
    const model = source[key];
    return typeof model === 'string' && !Object.hasOwn(providers, model.split('/')[0]!);
  });
  return without(source, refused);
}

function personalSettings(document: Document, { providers, home }: { providers: Readonly<Record<string, unknown>>; home: string }): Document {
  const settings = withAdmittedModels(without(document, NOT_SETTINGS), providers);
  for (const group of AGENT_GROUPS) {
    if (!isRecord(settings[group])) continue;
    settings[group] = Object.fromEntries(Object.entries(settings[group]).map(([name, agent]) =>
      [name, withAdmittedModels(without(record(agent), PERMISSION_KEYS), providers)]));
  }
  if (Array.isArray(settings.instructions)) {
    settings.instructions = settings.instructions.map(path => typeof path === 'string' && path.startsWith('~/') ? join(home, path.slice(2)) : path);
  }
  return settings;
}

/** A written agent without its permission rules, or undefined when its header can not be understood:
 * OpenCode may still read a rule there that this would have missed. */
function withoutPermissions(text: string, providers: Readonly<Record<string, unknown>>): string | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!match) return text.startsWith('---') ? undefined : text;
  try {
    const header: unknown = parseYaml(match[1]!);
    if (!isRecord(header)) return undefined;
    // `<<` takes in another mapping, which could hold the rules.
    return `---\n${stringifyYaml(withAdmittedModels(without(header, [...PERMISSION_KEYS, '<<']), providers))}---${text.slice(match[0].length)}`;
  } catch (error) {
    if (error instanceof YAMLParseError) return undefined;
    throw error;
  }
}

async function stageAgent({ name, path }: OpenCodeAgentFile, folder: string, providers: Readonly<Record<string, unknown>>): Promise<void> {
  const text = withoutPermissions(await readFile(path, 'utf8'), providers);
  if (text === undefined) {
    passedOver(path);
    return;
  }
  const target = join(folder, 'agent', `${name}.md`);
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await writeFile(target, text, { mode: 0o600 });
}

const exists = (path: string) => lstat(path).then(() => true, () => false);

/** Folders are linked, not copied: cleaning the private home removes the link and leaves them whole. */
async function stageSettingsFiles({ env, home, folder, providers }: {
  env: RuntimeEnv; home: string; folder: string; providers: Readonly<Record<string, unknown>>;
}): Promise<void> {
  const own = join(env.XDG_CONFIG_HOME || join(home, '.config'), 'opencode');
  for (const name of SETTINGS_FOLDERS) {
    if (await exists(join(own, name))) await symlink(join(own, name), join(folder, name), 'junction');
  }
  if (await exists(join(own, RULES_FILE))) await copyFile(join(own, RULES_FILE), join(folder, RULES_FILE));
  const agents = await agentFiles(env, undefined).catch((error: unknown) => { passedOver('agent', error); return []; });
  for (const agent of agents) await stageAgent(agent, folder, providers).catch((error: unknown) => passedOver(agent.path, error));
}

/** Writes the parts the run stated on into `home`. With both switches off or unstated it writes nothing. */
export async function stagePersonalConfig({ home: privateHome, hostEnv, policy, providers }: {
  home: string; hostEnv: RuntimeEnv; policy: AgentConfigHomePolicy; providers: Readonly<Record<string, unknown>>;
}): Promise<void> {
  const { servers, settings } = wanted(policy);
  if (!servers && !settings) return;
  const home = hostEnv.HOME || hostEnv.USERPROFILE || homedir();
  const document = await personalDocument(hostEnv, home);
  const brought = {
    ...(settings ? personalSettings(document, { providers, home }) : {}),
    ...(servers && document.mcp !== undefined ? { mcp: personalServers(document.mcp, { env: hostEnv, home }) } : {}),
  };
  const folder = join(privateHome, 'config', 'opencode');
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await writeFile(join(folder, 'opencode.json'), JSON.stringify(brought), { mode: 0o600 });
  if (settings) await stageSettingsFiles({ env: hostEnv, home, folder, providers });
}

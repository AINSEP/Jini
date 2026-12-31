/**
 * @module personal-approval
 * Makes OpenCode ask, over ACP, before it calls one of the person's own MCP tools. OpenCode asks only
 * where a permission rule says so and the last matching rule wins, and inline rules come after the
 * person's files. So the added rules go in the inline config, and a server that an existing rule
 * already speaks about gets none: no rule of the host or the person is replaced or weakened.
 */
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { parseSettingsJson } from '../../model-discovery-config-types.js';
import { OPENCODE_CONFIG_ENV } from './constants.js';

/** One of the person's MCP servers, with the start of the names OpenCode gives its tools. */
export interface OpenCodePersonalServer {
  readonly serverName: string;
  readonly toolPrefix: string;
}

export interface OpenCodePersonalApproval {
  readonly env: NodeJS.ProcessEnv;
  readonly servers: readonly OpenCodePersonalServer[];
}

type Document = Record<string, unknown>;
type Rule = readonly [key: string, value: unknown];
type ReadText = (path: string) => Promise<string>;

const record = (value: unknown): Document => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Document : {};
const toolPrefix = (serverName: string) => `${serverName.replace(/[^a-zA-Z0-9_-]/g, '_')}_`;
const documentsIn = (dir: string) => [join(dir, 'opencode.json'), join(dir, 'opencode.jsonc')];

/** The directories from the filesystem root down to `cwd`, so nearer settings come later. */
export function lineage(cwd: string): string[] {
  const parent = dirname(cwd);
  return parent === cwd ? [cwd] : [...lineage(parent), cwd];
}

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
function parseDocument(raw: string | undefined): Document | undefined {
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

/** Enabled MCP servers other than the host's own, a later document's `enabled` winning. */
function personalServers(documents: readonly Document[], hostServerName: string): OpenCodePersonalServer[] {
  const enabled = new Map<string, boolean>();
  for (const document of documents) {
    for (const [name, server] of Object.entries(record(document.mcp))) {
      const flag = record(server).enabled;
      enabled.set(name, typeof flag === 'boolean' ? flag : enabled.get(name) ?? true);
    }
  }
  enabled.delete(hostServerName);
  return [...enabled].filter(([, on]) => on).map(([serverName]) => ({ serverName, toolPrefix: toolPrefix(serverName) }));
}

function permissionRecord(document: Document): Document {
  return typeof document.permission === 'string' ? { '*': document.permission } : record(document.permission);
}

/** The older `tools` switches count too: OpenCode turns them into rules ahead of `permission`. */
function rulesOf(document: Document): Rule[] {
  const switches = Object.entries(record(document.tools)).map(([key, on]): Rule => [key, on ? 'allow' : 'deny']);
  return [...switches, ...Object.entries(permissionRecord(document))];
}

const denies = (value: unknown) => value === 'deny' || Object.values(record(value)).includes('deny');

/** Whether an added `ask` for this server could change what an existing rule decides. A catch-all
 * allow or ask is only a default; a catch-all deny must stay. */
function governs([key, value]: Rule, prefix: string): boolean {
  if (key === '*') return denies(value);
  const stem = key.split(/[*?]/)[0]!;
  return key.startsWith(prefix) || (stem !== key && prefix.startsWith(stem));
}

function withAskRules({ env, inline, servers }: { env: NodeJS.ProcessEnv; inline: Document; servers: readonly OpenCodePersonalServer[] }): NodeJS.ProcessEnv {
  if (servers.length === 0) return env;
  const permission = { ...permissionRecord(inline), ...Object.fromEntries(servers.map(server => [`${server.toolPrefix}*`, 'ask'])) };
  return { ...env, [OPENCODE_CONFIG_ENV]: JSON.stringify({ ...inline, permission }) };
}

/**
 * The environment with an `ask` rule for each personal server no existing rule speaks about, and the
 * servers whose permission requests belong to the person. Undefined when a config source can not be
 * read or understood: without its rules nothing can be added safely.
 */
export async function openCodePersonalApproval(
  { env, cwd, hostServerName }: { env: NodeJS.ProcessEnv; cwd: string | undefined; hostServerName: string },
  { read = (path: string) => readFile(path, 'utf8') }: { read?: ReadText } = {},
): Promise<OpenCodePersonalApproval | undefined> {
  const inline = parseDocument(env[OPENCODE_CONFIG_ENV]);
  const files = await Promise.all(configPaths(env, cwd).map(path => readDocument(path, read)));
  if (!inline || files.includes(undefined)) return undefined;
  const documents = [...files as Document[], inline];
  const servers = personalServers(documents, hostServerName);
  const rules = documents.flatMap(rulesOf);
  const unspoken = servers.filter(server => !rules.some(rule => governs(rule, server.toolPrefix)));
  return { env: withAskRules({ env, inline, servers: unspoken }), servers };
}

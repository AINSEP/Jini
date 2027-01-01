/**
 * @module personal-approval
 * Makes OpenCode ask, over ACP, before it calls one of the person's own MCP tools. OpenCode asks only
 * where a permission rule says so and the last matching rule wins, and inline rules come after the
 * person's files. So the added rules go in the inline config, or in the environment's own permission
 * variable where that is set, because OpenCode applies it last.
 * An existing `allow` would skip the card, so a server spoken about is asked about too, by the layer
 * in `ask-layer`: it replaces no rule and every `deny` still decides.
 */
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse as parseYaml, YAMLParseError } from 'yaml';
import { parseSettingsJson } from '../../model-discovery-config-types.js';
import { askLayer, mergeRules, type Rule } from './ask-layer.js';
import { agentFiles, lineage, type OpenCodeAgentFile } from './config-directories.js';
import { OPENCODE_CONFIG_ENV } from './constants.js';

const PERMISSION_ENV = 'OPENCODE_PERMISSION';
const AGENT_GROUPS = ['agent', 'mode'] as const;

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
type ReadText = (path: string) => Promise<string>;

const record = (value: unknown): Document => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Document : {};
const toolPrefix = (serverName: string) => `${serverName.replace(/[^a-zA-Z0-9_-]/g, '_')}_`;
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
function switchesOf(document: Document): Document {
  return Object.fromEntries(Object.entries(record(document.tools)).map(([key, on]) => [key, on ? 'allow' : 'deny']));
}

// Original precedence before the ask layer handled explicit allows.
/**
 * @module personal-approval
 * Makes OpenCode ask, over ACP, before it calls one of the person's own MCP tools. OpenCode asks only
 * where a permission rule says so and the last matching rule wins, and inline rules come after the
 * person's files. So the added rules go in the inline config, and a server that an existing rule
 * already speaks about gets none: no rule of the host or the person is replaced or weakened.
 */

/** The rules every agent starts from. The permission variable is applied after the documents. */
function globalRules(documents: readonly Document[], variable: Document): Document {
  return mergeRules([...documents.map(switchesOf), ...documents.map(permissionRecord), variable]);
}

/** Only the two rule blocks are parsed: other keys often hold text that strict YAML rejects and
 * OpenCode forgives. */
function frontmatterRules(text: string): Document {
  const header = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
  const blocks = header.replace(/^#.*$/gm, '').split(/\r?\n(?=\S)/).filter(block => /^(permission|tools):/.test(block));
  try {
    return record(parseYaml(blocks.join('\n')));
  } catch (error) {
    if (!(error instanceof YAMLParseError)) throw error;
    return {};
  }
}

/** Markdown agents as config documents, so their rules count like those of a JSON `agent` section. */
async function markdownDocuments(env: NodeJS.ProcessEnv, cwd: string | undefined, read: ReadText, retry = true): Promise<Document[] | undefined> {
  try {
    const found: readonly OpenCodeAgentFile[] = await agentFiles(env, cwd);
    return await Promise.all(found.map(async ({ name, path }) => ({ agent: { [name]: frontmatterRules(await read(path)) } })));
  } catch (error) {
    // An agent can disappear between enumeration and reading. Rebuild the complete list once.
    if (retry && (error as NodeJS.ErrnoException)?.code === 'ENOENT') return markdownDocuments(env, cwd, read, false);
    return undefined;
  }
}

/** One agent's own rules. OpenCode folds a `mode` entry into the agent after the inline document, so
 * where there is one the layer goes there. */
function agentRules(documents: readonly Document[], name: string): { group: typeof AGENT_GROUPS[number]; rules: Document } {
  const [agent, mode] = AGENT_GROUPS.map(group => mergeRules(documents.map(document => {
    const entry = record(record(document[group])[name]);
    return mergeRules([switchesOf(entry), permissionRecord(entry)]);
  })));
  return { group: Object.keys(mode!).length ? 'mode' : 'agent', rules: mergeRules([agent!, mode!]) };
}

const appended = (permission: Document, layer: readonly Rule[]) => ({ ...permission, ...Object.fromEntries(layer) });

/** `inline` with a layer on each agent whose own rules would override the global one. */
function withAgentLayers(inline: Document, documents: readonly Document[], prefixes: readonly string[]): Document {
  const names = new Set(documents.flatMap(document => AGENT_GROUPS.flatMap(group => Object.keys(record(document[group])))));
  return [...names].reduce((config, name) => {
    const { group, rules } = agentRules(documents, name);
    const layer = askLayer({ rules, prefixes, everyServer: false });
    if (!layer.length) return config;
    const agents = record(config[group]);
    const entry = record(agents[name]);
    return { ...config, [group]: { ...agents, [name]: { ...entry, permission: appended(permissionRecord(entry), layer) } } };
  }, inline);
}

function withAskRules(
  { env, inline, documents, prefixes }: { env: NodeJS.ProcessEnv; inline: Document; documents: readonly Document[]; prefixes: readonly string[] },
): NodeJS.ProcessEnv {
  // OpenCode skips a variable it can not parse, so such a one holds no rules.
  const variable = permissionRecord({ permission: parseSettingsJson({ raw: env[PERMISSION_ENV] ?? '' }) ?? {} });
  const layer = askLayer({ rules: globalRules(documents, variable), prefixes, everyServer: true });
  const layered = withAgentLayers(inline, documents, prefixes);
  const inVariable = Object.keys(variable).length > 0;
  const config = inVariable || !layer.length ? layered : { ...layered, permission: appended(permissionRecord(layered), layer) };
  return {
    ...env,
    ...(config === inline ? {} : { [OPENCODE_CONFIG_ENV]: JSON.stringify(config) }),
    ...(inVariable && layer.length ? { [PERMISSION_ENV]: JSON.stringify(appended(variable, layer)) } : {}),
  };
}

/**
 * The environment with an `ask` rule for each personal server that no `deny` covers as a whole, and
 * the servers whose permission requests belong to the person. Undefined when a config source can not
 * be read or understood: without its rules nothing can be added safely.
 */
export async function openCodePersonalApproval(
  { env, cwd, hostServerName }: { env: NodeJS.ProcessEnv; cwd: string | undefined; hostServerName: string },
  { read = (path: string) => readFile(path, 'utf8') }: { read?: ReadText } = {},
): Promise<OpenCodePersonalApproval | undefined> {
  const inline = parseDocument(env[OPENCODE_CONFIG_ENV]);
  const files = await Promise.all(configPaths(env, cwd).map(path => readDocument(path, read)));
  const markdown = await markdownDocuments(env, cwd, read);
  if (!inline || !markdown || files.includes(undefined)) return undefined;
  const servers = personalServers([...files as Document[], inline], hostServerName);
  if (!servers.length) return { env, servers };
  const documents = [...files as Document[], ...markdown, inline];
  return { env: withAskRules({ env, inline, documents, prefixes: servers.map(server => server.toolPrefix) }), servers };
}

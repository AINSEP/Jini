/**
 * @module capability-limits
 * Turns single native capabilities off for a run that reads the person's own OpenCode configuration.
 * The inline document comes after the person's files and the last matching rule wins, so each tool gets
 * a `deny` at the end of every rule set: the global one and each agent's own. The person's MCP servers
 * are switched off by name. What OpenCode gives no way to turn off is named in a notice.
 */
import { readFile } from 'node:fs/promises';
import type { NativeCapabilities } from '@jini-ai/core/contracts/agents';
import { NATIVE_CAPABILITY_LABELS } from '../../native-capability-labels.js';
import { parseSettingsJson } from '../../model-discovery-config-types.js';
import { mergeRules } from './ask-layer.js';
import { configPaths, parseDocument, readDocument } from './config-documents.js';
import { managedConfigExists } from './config-home.js';
import { OPENCODE_CONFIG_ENV } from './constants.js';
import { agentFiles } from './config-directories.js';
import { BUILT_IN_AGENTS } from './held-tools.js';
import { OPENCODE_CAPABILITY_TOOLS, permissionKey } from './mcp-config.js';
import { markdownDocuments } from './personal-approval.js';

type Document = Record<string, unknown>;
const AGENT_GROUPS = ['agent', 'mode'] as const;
type Group = typeof AGENT_GROUPS[number];
type Key = keyof NativeCapabilities;

const PERMISSION_ENV = 'OPENCODE_PERMISSION';
const record = (value: unknown): Document => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Document : {};
const permissionRecord = (permission: unknown): Document => typeof permission === 'string' ? { '*': permission } : record(permission);

/** The person's configuration, as far as it could be read. */
interface Personal { readonly documents: readonly Document[]; readonly written: readonly string[]; readonly complete: boolean }

async function readPersonal(env: NodeJS.ProcessEnv, cwd: string | undefined): Promise<Personal> {
  const read = (path: string) => readFile(path, 'utf8');
  const documents = await Promise.all(configPaths(env, cwd).map(path => readDocument(path, read)));
  const markdown = await markdownDocuments(env, cwd, read);
  // One written agent that can not be read hides the rules of all, but not their names.
  const names = markdown ? [] : await agentFiles(env, cwd).then(files => files.map(file => file.name), () => []);
  return { documents: [...documents.filter(document => document !== undefined), ...markdown ?? []], written: names,
    complete: markdown !== undefined && !documents.includes(undefined) };
}

/** The keys OpenCode checks for the tools of each switch that is off. Newer builds name the shell `shell`. */
function deniedKeys(off: readonly Key[]): string[] {
  const tools = off.flatMap(key => Object.hasOwn(OPENCODE_CAPABILITY_TOOLS, key) ? [...OPENCODE_CAPABILITY_TOOLS[key as keyof typeof OPENCODE_CAPABILITY_TOOLS]] : []);
  return [...new Set([...tools.flatMap(tool => [tool, permissionKey(tool)]), ...(off.includes('shell') ? ['shell'] : [])])];
}

/** The keys one rule set starts from. The older `tools` switches come ahead of `permission`, and OpenCode
 * files a switch for its write or patch tool under `edit`. */
function ruleKeys(source: Document): string[] {
  const switches = Object.keys(record(source.tools));
  return [...switches, ...switches.map(permissionKey), ...Object.keys(permissionRecord(source.permission))];
}

/** Whether `key`, which differs from a tool's name only by a `?`, also matches another name in the rules. */
function matchesOther(key: string, tool: string, taken: ReadonlySet<string>): boolean {
  const at = key.indexOf('?');
  return [...taken].some(name => name !== tool && name.length === tool.length
    && name.slice(0, at) === tool.slice(0, at) && name.slice(at + 1) === tool.slice(at + 1));
}

/** A key that matches one tool and is not `taken`, so it lands after every rule instead of changing one
 * in its earlier place. OpenCode makes an ending ` *` optional and a tool name has no space; `?` stands
 * for any one character, for the rare person who wrote that key too. */
/* The plain name is as exact as the ` *` form, so `?` is left for when both are written, in a place where
 * it takes in no other tool the rules name. Stars, which can always be one more, come last. */
function lastKey(tool: string, taken: ReadonlySet<string>): string {
  const wild = [...tool].map((_, at) => `${tool.slice(0, at)}?${tool.slice(at + 1)}`).reverse()
    .filter(key => !matchesOther(key, tool, taken));
  const free = [`${tool} *`, tool, ...wild.flatMap(key => [`${key} *`, key])].find(key => !taken.has(key));
  if (free !== undefined) return free;
  let stars = '**';
  while (taken.has(`${tool.slice(0, -1)}${stars}${tool.slice(-1)}`)) stars += '*';
  return `${tool.slice(0, -1)}${stars}${tool.slice(-1)}`;
}

/** `permission` with a deny for each tool after all the rules OpenCode merges into the same set. */
function withDenies(permission: unknown, sources: readonly Document[], denied: readonly string[]): Document {
  const own = permissionRecord(permission);
  const taken = new Set([...sources.flatMap(ruleKeys), ...Object.keys(own)]);
  return mergeRules([own, Object.fromEntries(denied.map(tool => [lastKey(tool, taken), 'deny']))]);
}

/** One group of `inline` with the denies on each named agent. Both groups end up in the agent of that
 * name, so a key written in either is taken. */
function withAgentDenies({ inline, all, group, names, denied }: {
  inline: Document; all: readonly Document[]; group: Group; names: readonly string[]; denied: readonly string[];
}): Document {
  const agents = record(inline[group]);
  const limited = names.map(name => {
    const own = record(agents[name]);
    const sources = all.flatMap(document => AGENT_GROUPS.map(each => record(record(document[each])[name])));
    return [name, { ...own, permission: withDenies(own.permission, sources, denied) }];
  });
  return { ...inline, [group]: { ...agents, ...Object.fromEntries(limited) } };
}

/** An agent's own rules come after the global ones. OpenCode folds a `mode` entry into the agent of that
 * name after the inline document's `agent`, so there the denies go in `mode`. */
function withToolsOff(env: NodeJS.ProcessEnv, inline: Document, { documents, written }: Personal, denied: readonly string[]): { env: NodeJS.ProcessEnv; inline: Document } {
  if (!denied.length) return { env, inline };
  const all = [...documents, inline];
  const named = (group: Group) => all.flatMap(document => Object.keys(record(document[group])));
  const modes = [...new Set(named('mode'))];
  const agents = [...new Set([...BUILT_IN_AGENTS, ...written, ...named('agent')])].filter(name => !modes.includes(name));
  const limited = withAgentDenies({ all, group: 'agent', names: agents, denied, inline });
  const both = modes.length ? withAgentDenies({ all, group: 'mode', names: modes, denied, inline: limited }) : limited;
  // OpenCode applies the environment's own rules after every document, and skips a value it can not parse.
  const variable = parseSettingsJson({ raw: env[PERMISSION_ENV] ?? '' });
  if (!variable) return { env, inline: { ...both, permission: withDenies(inline.permission, all, denied) } };
  const rules = withDenies(variable, all, denied);
  return { env: { ...env, [PERMISSION_ENV]: JSON.stringify(rules) }, inline: both };
}

/** The host's own servers are those the inline document defines, and its bridge. */
function withServersOff(inline: Document, { documents }: Personal, hostServerName: string): Document {
  const host = record(inline.mcp);
  const personal = documents.flatMap(document => Object.keys(record(document.mcp)))
    .filter(name => name !== hostServerName && !Object.hasOwn(host, name));
  return personal.length ? { ...inline, mcp: { ...host, ...Object.fromEntries(personal.map(name => [name, { enabled: false }])) } } : inline;
}

/** What OpenCode may still do against the switches: a managed configuration is applied after everything
 * here, one that can not be read may name an agent or a server, and settings files always load. */
function unmet(off: readonly Key[], { complete }: Personal, managed: boolean): readonly Key[] {
  const uncertain = managed || !complete;
  return off.filter(key => key === 'userSettings' || (uncertain && key !== 'loginEnvironment'));
}

function noticeFor(keys: readonly Key[]): string | undefined {
  if (!keys.length) return undefined;
  const switches = new Intl.ListFormat('en', { type: 'conjunction' }).format(keys.map(key => `'${NATIVE_CAPABILITY_LABELS[key] ?? key}'`));
  return `OpenCode can not turn all of this off for this answer: ${switches}. It still reads its own settings files, and they can allow part of it.`;
}

/** The environment with the switches that are off applied, and a notice naming those OpenCode can not
 * fully honor. Nothing off leaves the environment as it was. */
export async function limitOpenCodeCapabilities(
  { env, cwd, hostServerName, nativeCapabilities }: {
    env: NodeJS.ProcessEnv; cwd: string | undefined; hostServerName: string; nativeCapabilities: Partial<NativeCapabilities> | undefined;
  },
  { managedConfig = () => managedConfigExists(env.ProgramData) }: { managedConfig?: () => boolean } = {},
): Promise<{ env: NodeJS.ProcessEnv; notice?: string }> {
  const off = (Object.keys(NATIVE_CAPABILITY_LABELS) as Key[]).filter(key => nativeCapabilities?.[key] === false);
  if (!off.length) return { env };
  const personal = await readPersonal(env, cwd);
  // The bridge merge starts from an empty document where this one can not be parsed, and so does this.
  const host = parseDocument(env[OPENCODE_CONFIG_ENV]) ?? {};
  const limited = withToolsOff(env, host, personal, deniedKeys(off));
  const inline = off.includes('userMcp') ? withServersOff(limited.inline, personal, hostServerName) : limited.inline;
  const notice = noticeFor(unmet(off, personal, managedConfig()));
  return { env: { ...limited.env, [OPENCODE_CONFIG_ENV]: JSON.stringify(inline) }, ...(notice === undefined ? {} : { notice }) };
}

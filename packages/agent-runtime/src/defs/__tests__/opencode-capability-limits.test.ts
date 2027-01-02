/** Single switches off without a private folder: what OpenCode would then decide, and what is reported. */
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NativeCapabilities } from '@jini-ai/core/contracts/agents';
import { limitOpenCodeCapabilities } from '../opencode/capability-limits.js';
import { holdNativeTools, releaseHeldTools } from '../opencode/held-tools.js';

let home: string;
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'opencode-limits-')); });
afterEach(() => rm(home, { recursive: true, force: true }));

async function write(path: string, content: unknown) {
  const file = join(home, '.config/opencode', path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, typeof content === 'string' ? content : JSON.stringify(content));
}

type Rules = Record<string, unknown>;
const limit = (off: Partial<NativeCapabilities>, { inline = {}, variable, managed = false }: { inline?: Rules; variable?: Rules; managed?: boolean } = {}) =>
  limitOpenCodeCapabilities({ cwd: home, hostServerName: 'jini', nativeCapabilities: off, env: {
    HOME: home, OPENCODE_DISABLE_PROJECT_CONFIG: 'true', OPENCODE_CONFIG_CONTENT: JSON.stringify(inline),
    ...(variable ? { OPENCODE_PERMISSION: JSON.stringify(variable) } : {}) } }, { managedConfig: () => managed });
const inlineOf = (env: NodeJS.ProcessEnv) => JSON.parse(env.OPENCODE_CONFIG_CONTENT!) as { permission?: Rules; agent?: Record<string, { permission?: Rules }>; mode?: Record<string, { permission?: Rules }>; mcp?: Rules };

/** OpenCode's matcher: an ending ` *` is optional. */
const matches = (name: string, key: string) => {
  const source = key.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${source.endsWith(' .*') ? `${source.slice(0, -3)}( .*)?` : source}$`, 's').test(name);
};
const asRules = (rules: unknown): Rules => typeof rules === 'string' ? { '*': rules } : (rules ?? {}) as Rules;
/** A key keeps its first place and takes the last value, as in OpenCode's merge. */
const merge = (...all: unknown[]) => Object.assign({}, ...all.map(asRules)) as Rules;
const decide = (tool: string, ...sets: Rules[]) => sets.flatMap(rules => Object.entries(rules)).findLast(([key]) => matches(tool, key))?.[1];

describe('a switch off', () => {
  it.each([
    ['shell', ['bash', 'shell']], ['fileWrite', ['edit', 'write', 'patch', 'apply_patch']], ['subagents', ['task']],
    ['web', ['webfetch', 'websearch']], ['workflows', ['plan_enter', 'plan_exit', 'todowrite']], ['userSettings', ['skill']],
  ] as const)('denies the tools of %s over the person\'s own rules, for every agent', async (key, tools) => {
    const allowAll = { ...Object.fromEntries(tools.map(tool => [tool, 'allow'])), '*': 'allow' };
    const file = { permission: allowAll, agent: { mine: { permission: allowAll } }, mode: { old: { permission: allowAll } } };
    await write('opencode.json', file);
    await write('agent/written.md', '---\npermission: allow\n---\nHelp.');
    const { env } = await limit({ [key]: false });
    const inline = inlineOf(env);
    const global = merge(file.permission, inline.permission);
    for (const tool of tools) {
      expect(decide(tool, global)).toBe('deny');
      expect(decide(tool, global, merge(file.agent.mine.permission, inline.agent!.mine!.permission))).toBe('deny');
      expect(decide(tool, global, merge('allow', inline.agent!.written!.permission))).toBe('deny');
      expect(decide(tool, global, merge(inline.agent!.old?.permission, file.mode.old.permission, inline.mode!.old!.permission))).toBe('deny');
    }
    expect(decide('read', global)).toBe('allow');
    expect(decide('brave_search', global)).toBe('allow');
  });

  it('keeps the rules already there and holds after the delete hook lets go', async () => {
    const { env } = await limit({ shell: false }, { inline: { theme: 'x', permission: { edit: 'ask' } } });
    const inline = inlineOf(await holdNativeTools({ env, cwd: home }));
    releaseHeldTools(inline);
    expect(inline).toMatchObject({ theme: 'x' });
    expect(decide('edit', asRules(inline.permission))).toBe('ask');
    expect(decide('bash', asRules(inline.permission))).toBe('deny');
  });

  it('puts its rules in the permission variable when that is set, because OpenCode applies it last', async () => {
    const { env } = await limit({ web: false }, { variable: { webfetch: 'allow', '*': 'allow' } });
    expect(decide('webfetch', merge(inlineOf(env).permission, JSON.parse(env.OPENCODE_PERMISSION!)))).toBe('deny');
  });

  it('turns off the person\'s MCP servers for userMcp and leaves the host\'s alone', async () => {
    await write('opencode.json', { mcp: { notes: { type: 'remote', url: 'https://a.test', headers: { Authorization: 'fixture-token' } }, jini: {}, shared: {} } });
    const { env, notice } = await limit({ userMcp: false }, { inline: { mcp: { shared: { type: 'remote', url: 'https://host.test' } } } });
    expect(inlineOf(env).mcp).toEqual({ shared: { type: 'remote', url: 'https://host.test' }, notes: { enabled: false } });
    expect(notice).toBeUndefined();
  });
});

/** One document's agent entry as OpenCode reads it: the older `tools` come first, its write tools as `edit`. */
const entryRules = ({ permission, tools = {} }: { permission?: unknown; tools?: Record<string, boolean> } = {}) => merge(
  Object.fromEntries(Object.entries(tools).map(([key, on]) => [['write', 'patch'].includes(key) ? 'edit' : key, on ? 'allow' : 'deny'])), permission);

describe('a rule the person wrote under the added key', () => {
  const taken = { 'bash *': 'allow', 'shell *': 'allow', '*': 'allow' };
  const denied = (...sets: Rules[]) => ['bash', 'shell'].map(tool => decide(tool, ...sets));

  it('in a written agent', async () => {
    await write('agent/written.md', '---\ndescription: Helps: always\npermission:\n  "bash *": allow\n  "shell *": allow\n  "*": allow\n---\nHelp.');
    const { env } = await limit({ shell: false });
    expect(denied(merge(taken, inlineOf(env).agent!.written!.permission))).toEqual(['deny', 'deny']);
  });

  it('in an agent that a mode of the same name is folded into', async () => {
    const file = { agent: { both: { permission: taken } }, mode: { both: { prompt: 'Hi' } } };
    await write('opencode.json', file);
    const { env } = await limit({ shell: false });
    expect(denied(merge(file.agent.both.permission, inlineOf(env).mode!.both!.permission))).toEqual(['deny', 'deny']);
  });

  it('in the older tools switches, of the document and of an agent', async () => {
    const tools = { 'bash *': true, 'shell *': true, 'edit *': true, write: true, '*': true };
    await write('opencode.json', { tools, agent: { mine: { tools } } });
    const { env } = await limit({ shell: false, fileWrite: false });
    const inline = inlineOf(env);
    for (const rules of [merge(entryRules({ tools }), inline.permission), merge(entryRules({ tools }), inline.agent!.mine!.permission)]) {
      expect(denied(rules)).toEqual(['deny', 'deny']);
      expect(decide('edit', rules)).toBe('deny');
    }
  });

  it.each([
    ['the key with a space', { 'bash *': 'allow' }, ['bask', 'basil']],
    ['the plain name too', { 'bash *': 'allow', bash: 'allow' }, ['basil', 'rash']],
    ['a wildcard form too', { 'bash *': 'allow', bash: 'allow', 'bas? *': 'allow', 'bas?': 'allow' }, ['basil', 'rash']],
    ['a tool the wildcard form would match', { 'bash *': 'allow', bash: 'allow', base: 'allow' }, ['base', 'basil']],
    ['every form with one wildcard', { ...Object.fromEntries(['bash', 'bas?', 'ba?h', 'b?sh', '?ash'].flatMap(key => [[key, 'allow'], [`${key} *`, 'allow']])), 'bas**h': 'allow' }, ['read', 'brave_search']],
  ])('uses a free key, and no broader one than it needs, for %s', async (_name, rules, others) => {
    const permission = { ...rules, '*': 'allow' };
    await write('opencode.json', { permission });
    const decided = merge(permission, inlineOf((await limit({ shell: false })).env).permission);
    expect(decide('bash', decided)).toBe('deny');
    for (const other of others) expect(decide(other, decided)).toBe('allow');
  });
});

describe('the agents it reaches', () => {
  it('names a written agent by its header, as OpenCode does', async () => {
    await write('agent/file.md', '---\nname: renamed\npermission: allow\n---\nHelp.');
    const { agent } = inlineOf((await limit({ shell: false })).env);
    expect(decide('bash', merge('allow', agent!.renamed?.permission))).toBe('deny');
    expect(agent).not.toHaveProperty('file');
  });

  it('keeps a written mode an agent, because OpenCode loads it as one', async () => {
    await write('mode/focus.md', '---\npermission: allow\n---\nFocus.');
    const { agent, mode } = inlineOf((await limit({ shell: false })).env);
    expect(decide('bash', merge('allow', agent!.focus!.permission))).toBe('deny');
    expect(mode).toBeUndefined();
  });

  it('still names the written agents when one of them can not be read', async () => {
    await write('agent/fine.md', 'Help.');
    await mkdir(join(home, '.config/opencode/agent/folder'), { recursive: true });
    await symlink(join(home, '.config/opencode/agent/folder'), join(home, '.config/opencode/agent/broken.md'));
    const { env, notice } = await limit({ shell: false });
    expect(decide('bash', merge('allow', inlineOf(env).agent!.fine!.permission))).toBe('deny');
    expect(notice).toMatch(/Bash\/shell/);
  });
});

it('leaves a permission variable that is only a word, which OpenCode reads no rule from', async () => {
  const { env } = await limitOpenCodeCapabilities({ cwd: home, hostServerName: 'jini', nativeCapabilities: { shell: false },
    env: { HOME: home, OPENCODE_DISABLE_PROJECT_CONFIG: 'true', OPENCODE_PERMISSION: '"allow"' } }, { managedConfig: () => false });
  expect(env.OPENCODE_PERMISSION).toBe('"allow"');
  expect(decide('bash', asRules(inlineOf(env).permission))).toBe('deny');
});

describe('what it reports', () => {
  it('is silent when everything asked for holds', async () => {
    expect((await limit({ shell: false, web: false, userMcp: false })).notice).toBeUndefined();
    const untouched = await limit({ shell: true });
    expect(untouched.notice).toBeUndefined();
    expect(untouched.env.OPENCODE_CONFIG_CONTENT).toBe('{}');
  });

  it('says that the person\'s settings still load', async () => {
    expect((await limit({ userSettings: false })).notice).toMatch(/Your skills and settings/);
  });

  it('names every switch that a managed or unreadable configuration can undo, and shows none of its text', async () => {
    expect((await limit({ shell: false }, { managed: true })).notice).toMatch(/Bash\/shell/);
    await write('opencode.json', '{ "mcp": fixture-token');
    const { env, notice } = await limit({ userMcp: false, web: false });
    expect(notice).toMatch(/Your MCP servers/);
    expect(notice).toMatch(/Web fetch\/search/);
    expect(notice).not.toMatch(new RegExp(`fixture-token|${home}`));
    expect(decide('webfetch', asRules(inlineOf(env).permission))).toBe('deny');
  });
});

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { holdNativeTools, releaseHeldTools } from '../opencode/held-tools.js';
import { OPENCODE_CONFIG_ENV } from '../opencode/constants.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

const HELD = { 'b**a**s**h': 'deny', 's**h**e**l**l': 'deny', 'e**d**i**t': 'deny' };

async function workspace(files: Record<string, string> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'opencode-held-'));
  roots.push(root);
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return { root, cwd: join(root, 'project'), env: { HOME: join(root, 'home') } as NodeJS.ProcessEnv };
}

const config = (env: NodeJS.ProcessEnv) => JSON.parse(env[OPENCODE_CONFIG_ENV]!);

it('adds its own deny rules after the existing ones, globally and for the built-in agents', async () => {
  const { env, cwd } = await workspace();
  const inline = { permission: { bash: { 'git status': 'allow', '*': 'deny' } }, mcp: { jini: {} }, agent: { plan: { model: 'm', permission: 'allow' } } };
  const held = config(await holdNativeTools({ env: { ...env, [OPENCODE_CONFIG_ENV]: JSON.stringify(inline) }, cwd }));
  expect(Object.entries(held.permission)).toEqual([['bash', inline.permission.bash], ...Object.entries(HELD)]);
  expect(held.agent.plan).toEqual({ model: 'm', permission: { '*': 'allow', ...HELD } });
  for (const name of ['build', 'general', 'explore']) expect(held.agent[name]).toEqual({ permission: HELD });
  expect(held.mcp).toEqual(inline.mcp);
});

it('holds every agent the configuration files and agent directories name', async () => {
  const { env, cwd } = await workspace({
    'home/.config/opencode/opencode.json': '{ "agent": { "from-global": {} }, "mode": { "from-mode": {} } } // a comment',
    'project/opencode.jsonc': '{ "agent": { "from-project": {} } }',
    'project/.opencode/agent/written.md': '---\n---\n',
    'project/.opencode/agents/team/nested.md': 'body',
    'project/.opencode/agent/notes.txt': 'not an agent',
    'home/.opencode/modes/from-home.md': 'body',
    'extra/mode/from-directory.md': 'body',
  });
  const held = config(await holdNativeTools({ env: { ...env, OPENCODE_CONFIG_DIR: join(dirname(cwd), 'extra') }, cwd }));
  expect(Object.keys(held.agent).sort()).toEqual(['build', 'explore', 'from-directory', 'from-global', 'from-home',
    'from-mode', 'from-project', 'general', 'plan', 'team/nested', 'written']);
});

it('leaves project agents out when the project configuration is turned off', async () => {
  const { env, cwd } = await workspace({ 'project/.opencode/agent/written.md': 'body' });
  const held = config(await holdNativeTools({ env: { ...env, OPENCODE_DISABLE_PROJECT_CONFIG: 'true' }, cwd }));
  expect(Object.keys(held.agent)).not.toContain('written');
});

it('holds the permission variable, which OpenCode applies after the documents', async () => {
  const { env, cwd } = await workspace();
  const held = await holdNativeTools({ env: { ...env, OPENCODE_PERMISSION: '{"bash":"allow"}' }, cwd });
  expect(JSON.parse(held.OPENCODE_PERMISSION!)).toEqual({ bash: 'allow', ...HELD });
});

it.each([
  ['a configuration file', { 'project/opencode.json': '{ not json' }, {}, 'configuration file can not be read'],
  ['the permission variable', {}, { OPENCODE_PERMISSION: 'allow everything' }, 'OPENCODE_PERMISSION can not be understood'],
])('refuses to start when %s can not be understood', async (_name, files, extra, message) => {
  const { env, cwd } = await workspace(files as Record<string, string>);
  await expect(holdNativeTools({ env: { ...env, ...extra }, cwd })).rejects.toThrow(message);
});

it('refuses to start when an agent directory can not be listed', async () => {
  const { env, cwd, root } = await workspace({ 'home/.config/opencode/agent': 'x' });
  // A file in the directory's place is no agents; a loop in the path is an unreadable one.
  await expect(holdNativeTools({ env, cwd })).resolves.toBeTruthy();
  const { symlink } = await import('node:fs/promises');
  await symlink('agents', join(root, 'home/.config/opencode/agents'));
  await expect(holdNativeTools({ env, cwd })).rejects.toMatchObject({ code: 'ELOOP' });
});

it('releases exactly its own rules, leaving every other rule as loaded', () => {
  const own = { '*': 'ask', bash: 'allow', edit: { '*.md': 'deny' } };
  const loaded = { permission: { ...own, ...HELD }, agent: { build: { permission: { ...own, ...HELD } }, plan: {} },
    mode: { old: { permission: { ...HELD } } }, theme: 'x' };
  releaseHeldTools(loaded);
  expect(loaded).toEqual({ permission: own, agent: { build: { permission: own }, plan: {} }, mode: { old: { permission: {} } }, theme: 'x' });
});

it.each([undefined, null, 'allow', {}])('ignores a configuration without rules (%s)', value => {
  expect(() => releaseHeldTools(value)).not.toThrow();
});

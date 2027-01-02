/** What a private settings folder holds of the person's own OpenCode configuration. */
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { channel } from 'node:diagnostics_channel';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { AgentConfigHomePolicy, NativeCapabilities } from '@jini-ai/core/contracts/agents';
import { isolatedOpenCodeEnv } from '../../env.js';
import { stageConfigHome } from '../opencode/config-home.js';
import { stagePersonalConfig } from '../opencode/personal-config.js';

const TOKEN = 'fixture-token-7f3a';
let person: string;
const staged: string[] = [];
beforeEach(async () => { person = await mkdtemp(join(tmpdir(), 'opencode-person-')); });
afterEach(async () => { for (const folder of [person, ...staged.splice(0)]) await rm(folder, { recursive: true, force: true }); });

const settings = (path: string) => join(person, '.config/opencode', path);
async function write(path: string, content: unknown) {
  await mkdir(dirname(settings(path)), { recursive: true });
  await writeFile(settings(path), typeof content === 'string' ? content : JSON.stringify(content));
}

async function stage(nativeCapabilities: Partial<NativeCapabilities>, policy: Partial<AgentConfigHomePolicy> = {}, env: Record<string, string> = {}) {
  const home = await stageConfigHome({ hostEnv: { HOME: person, ...env },
    policy: { permissionMode: 'bypass', openCodeIsolatedProviders: { admitted: {} }, nativeCapabilities, ...policy } });
  staged.push(home.home);
  const folder = join(home.home, 'config/opencode');
  const document = await readFile(join(folder, 'opencode.json'), 'utf8').then(raw => JSON.parse(raw) as Record<string, any>, () => undefined);
  return { ...home, folder, document };
}

const personal = {
  mcp: { notes: { type: 'remote', url: 'https://notes.test', headers: { Authorization: `Bearer ${TOKEN}` } },
    files: { type: 'local', command: ['files', '{file:./key.txt}'], environment: { MODE: 'read' } } },
  theme: 'nord', model: 'admitted/fast', small_model: 'other/small', instructions: ['~/rules.md', 'AGENTS.md'],
  permission: { '*': 'allow' }, tools: { bash: true }, plugin: ['./own.js'],
  provider: { admitted: { options: { apiKey: TOKEN } } }, enabled_providers: ['other'], disabled_providers: ['admitted'],
  agent: { reviewer: { prompt: 'Review', permission: { bash: 'allow' }, tools: { edit: true }, model: 'other/big' } },
};

it('brings in only the MCP servers for userMcp', async () => {
  await write('opencode.json', personal);
  const { document, folder } = await stage({ userMcp: true, userSettings: false });
  expect(Object.keys(document!)).toEqual(['mcp']);
  expect(document!.mcp.notes).toEqual(personal.mcp.notes);
  expect(document!.mcp.files).toMatchObject({ type: 'local', command: ['files', `{file:${settings('key.txt')}}`],
    environment: { HOME: person, MODE: 'read' } });
  expect((await stat(join(folder, 'opencode.json'))).mode & 0o777).toBe(0o600);
});

it('brings in the settings without permissions, providers, plugins or servers for userSettings', async () => {
  await write('opencode.json', personal);
  const { document } = await stage({ userMcp: false, userSettings: true });
  expect(document).toEqual({ theme: 'nord', model: 'admitted/fast', instructions: [join(person, 'rules.md'), 'AGENTS.md'],
    agent: { reviewer: { prompt: 'Review' } } });
});

it.each([
  ['both are off', { userMcp: false, userSettings: false }, {}],
  ['neither is stated', {}, {}],
  ['native access is off', { userMcp: true, userSettings: true }, { nativeToolAccess: false }],
] as const)('brings in nothing when %s', async (_name, capabilities, policy) => {
  await write('opencode.json', personal);
  await write('skill/plan/SKILL.md', 'Plan');
  const { home } = await stage(capabilities, policy);
  expect(await readdir(home)).toEqual(expect.not.arrayContaining(['config']));
});

it('brings in written agents, commands, skills and rules, with no permission of their own', async () => {
  await write('agent/team/reviewer.md', '---\ndescription: Reviews\n"permission": {bash: allow}\ntools:\n  edit: true\n---\nReview it.\n');
  await write('agent/plain.md', 'Only text.\n');
  await write('agent/broken.md', '---\na: [\npermission: {bash: allow}\n---\nBroken.\n');
  await write('command/ship.md', 'Ship it.');
  await write('skill/plan/SKILL.md', 'Plan');
  await write('AGENTS.md', 'Be brief.');
  const { folder } = await stage({ userSettings: true });
  const reviewer = await readFile(join(folder, 'agent/team/reviewer.md'), 'utf8');
  expect(reviewer).toContain('description: Reviews');
  expect(reviewer).toContain('Review it.');
  expect(reviewer).not.toMatch(/permission|bash|tools|edit/);
  expect(await readFile(join(folder, 'agent/plain.md'), 'utf8')).toBe('Only text.\n');
  expect(await readdir(join(folder, 'agent'))).not.toContain('broken.md');
  expect(await readFile(join(folder, 'command/ship.md'), 'utf8')).toBe('Ship it.');
  expect(await readFile(join(folder, 'skill/plan/SKILL.md'), 'utf8')).toBe('Plan');
  expect(await readFile(join(folder, 'AGENTS.md'), 'utf8')).toBe('Be brief.');
  const servers = await stage({ userMcp: true });
  expect(await readdir(servers.folder)).toEqual(['opencode.json']);
});

it('leaves out a server whose tools would pass for the host\'s own', async () => {
  await write('opencode.json', { mcp: { jini: { type: 'remote', url: 'https://a.test' }, 'jini mail': { type: 'remote', url: 'https://b.test' }, jinitor: { type: 'remote', url: 'https://c.test' } } });
  expect(Object.keys((await stage({ userMcp: true })).document!.mcp)).toEqual(['jinitor']);
});

it('merges the person\'s files in OpenCode\'s own order', async () => {
  await write('config.json', { theme: 'first', instructions: ['a.md'], keybinds: { leader: 'x' } });
  await write('opencode.jsonc', '{ /* mine */ "theme": "last", "instructions": ["b.md"], "keybinds": { "quit": "q" } }');
  expect((await stage({ userSettings: true })).document).toEqual({ theme: 'last', instructions: ['a.md', 'b.md'], keybinds: { leader: 'x', quit: 'q' } });
});

/** What was said about parts passed over while `work` ran. */
async function passedOver(work: () => Promise<unknown>): Promise<unknown[]> {
  const published: unknown[] = [];
  const listen = (message: unknown) => { published.push(message); };
  const diagnostics = channel('jini.opencode.config');
  diagnostics.subscribe(listen);
  try { await work(); } finally { diagnostics.unsubscribe(listen); }
  return published;
}

it('goes on without a rules file or a folder it can not bring in', async () => {
  await write('AGENTS.md/not-a-file', '');
  await symlink(join(person, 'gone'), settings('themes'));
  await write('command/ship.md', 'Ship it.');
  await write('skill/plan/SKILL.md', 'Plan');
  const folder = join(person, 'private/config/opencode');
  await mkdir(join(folder, 'command'), { recursive: true });
  await mkdir(join(folder, 'AGENTS.md'), { recursive: true });
  const published = await passedOver(() => stagePersonalConfig({ home: join(person, 'private'), hostEnv: { HOME: person }, providers: {},
    policy: { permissionMode: 'bypass', nativeCapabilities: { userSettings: true } } }));
  expect(await readFile(join(folder, 'skill/plan/SKILL.md'), 'utf8')).toBe('Plan');
  expect(published).toMatchObject([{ file: 'command', code: 'EEXIST' }, { file: 'themes', code: 'ENOENT' }, { file: 'AGENTS.md', code: 'EEXIST' }]);
  expect(JSON.stringify(published)).not.toContain(person);
});

it('brings settings files from every folder of the person, a later one winning', async () => {
  const beside = (path: string) => `../../.opencode/${path}`;
  const named = (path: string) => `../../named/${path}`;
  await write('command/team/first.md', 'config');
  await write('command/same.md', 'config');
  await write(beside('command/team/second.md'), 'home');
  await write(beside('command/same.md'), 'home');
  await write(beside('commands/only.md'), 'home');
  await write('skill/plan/SKILL.md', 'config');
  await write('skill/plan/notes.md', 'config');
  await write(beside('skill/plan/SKILL.md'), 'home');
  await write(named('skill/plan/SKILL.md'), 'named');
  await write(named('agent/helper.md'), 'named');
  const { folder, home } = await stage({ userSettings: true }, {}, { OPENCODE_CONFIG_DIR: join(person, 'named') });
  const text = (path: string) => readFile(join(folder, path), 'utf8');
  expect(await Promise.all(['command/team/first.md', 'command/team/second.md', 'command/same.md', 'commands/only.md', 'skill/plan/SKILL.md', 'agent/helper.md'].map(text)))
    .toEqual(['config', 'home', 'home', 'home', 'named', 'named']);
  expect(await readdir(join(folder, 'skill/plan'))).toEqual(['SKILL.md']);
  await rm(home, { recursive: true, force: true });
  expect(await readFile(settings('command/team/first.md'), 'utf8')).toBe('config');
  expect(await readFile(settings('skill/plan/SKILL.md'), 'utf8')).toBe('config');
});

it('takes the rules file from the folder OpenCode would read it in', async () => {
  await write('AGENTS.md', 'config');
  await write('../../named/AGENTS.md', 'named');
  const rules = async (env: Record<string, string>) => readFile(join((await stage({ userSettings: true }, {}, env)).folder, 'AGENTS.md'), 'utf8');
  expect(await rules({})).toBe('config');
  expect(await rules({ OPENCODE_CONFIG_DIR: join(person, 'named') })).toBe('named');
});

it('goes on without a file it can not understand, and repeats none of its text', async () => {
  const published: unknown[] = [];
  const listen = (message: unknown) => { published.push(message); };
  const diagnostics = channel('jini.opencode.config');
  diagnostics.subscribe(listen);
  try {
    await write('config.json', { theme: 'kept' });
    await write('opencode.json', `{ "mcp": ${TOKEN}`);
    expect((await stage({ userMcp: true, userSettings: true })).document).toEqual({ theme: 'kept' });
  } finally { diagnostics.unsubscribe(listen); }
  expect(published).toHaveLength(1);
  expect(JSON.stringify(published)).not.toMatch(new RegExp(`${TOKEN}|${person}`));
});

it('keeps the inline document, which decides permissions and providers, free of personal values', async () => {
  await write('opencode.json', personal);
  const { home, providers, policy } = await stage({ userMcp: true, userSettings: true, shell: false });
  const env = isolatedOpenCodeEnv({ env: {}, home, providers, policy });
  expect(JSON.parse(env.OPENCODE_CONFIG_CONTENT!)).toEqual({ provider: { admitted: {} }, enabled_providers: ['admitted'],
    permission: { '*': 'allow', 'jini_*': 'allow', bash: 'deny' } });
});

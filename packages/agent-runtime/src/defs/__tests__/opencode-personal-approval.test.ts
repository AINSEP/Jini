import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openCodePersonalApproval } from '../opencode/personal-approval.js';

const missing = () => Promise.reject(Object.assign(new Error('absent'), { code: 'ENOENT' }));
const files = (contents: Record<string, unknown>) => (path: string) =>
  path in contents ? Promise.resolve(JSON.stringify(contents[path])) : missing();
const approve = (inline: unknown, read = files({})) => openCodePersonalApproval(
  { env: { HOME: '/home/u', OPENCODE_CONFIG_CONTENT: JSON.stringify(inline), OPENCODE_DISABLE_PROJECT_CONFIG: 'true' },
    cwd: '/work', hostServerName: 'jini' },
  { read },
);
const written = (result: Awaited<ReturnType<typeof approve>>) => JSON.parse(result!.env.OPENCODE_CONFIG_CONTENT!);

describe('openCodePersonalApproval', () => {
  it('adds ask rules for the person\'s servers and keeps what the host passed', async () => {
    const result = await approve(
      { theme: 'dark', permission: { bash: 'deny' }, mcp: { jini: {}, 'my mail': {} } },
      files({ '/home/u/.config/opencode/opencode.json': { mcp: { notes: {}, off: { enabled: false } } } }),
    );
    expect(written(result)).toEqual({ theme: 'dark', mcp: { jini: {}, 'my mail': {} },
      permission: { bash: 'deny', 'notes_*': 'ask', 'my_mail_*': 'ask' } });
    expect(result!.servers).toEqual([{ serverName: 'notes', toolPrefix: 'notes_' }, { serverName: 'my mail', toolPrefix: 'my_mail_' }]);
  });

  it('keeps a deny that speaks about a server, and adds nothing over a catch-all deny', async () => {
    const own = await approve({}, files({ '/home/u/.config/opencode/opencode.json': {
      mcp: { mail: {}, notes: {} }, permission: { mail_delete: 'deny' } } }));
    // Order matters: the repeated deny has to follow the added ask.
    expect(Object.entries(written(own).permission)).toEqual([
      ['mail_*', 'ask'], ['notes_*', 'ask'], ['mail_delete *', 'deny']]);
    const denied = await approve({ permission: 'deny', mcp: { mail: {} } });
    expect(written(denied)).toEqual({ permission: 'deny', mcp: { mail: {} } });
  });

  it('returns nothing when a config can not be understood', async () => {
    await expect(approve({}, () => Promise.resolve('{ not json'))).resolves.toBeUndefined();
  });
});

type Permission = Record<string, unknown> | string | undefined;

/** OpenCode's own matcher and deep merge, so these tests check what OpenCode would decide. */
const matches = (name: string, key: string) => {
  const source = key.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${source.endsWith(' .*') ? `${source.slice(0, -3)}( .*)?` : source}$`, 's').test(name);
};
const deepMerge = (...records: Permission[]) => records.reduce<Record<string, unknown>>((merged, next) => {
  for (const [key, value] of Object.entries(typeof next === 'string' ? { '*': next } : next ?? {})) merged[key] = value;
  return merged;
}, {});

async function decide({ file, inline = {}, variable, agent, markdown }: {
  file: Record<string, any>; inline?: Record<string, any>; variable?: Permission; agent?: string; markdown?: { text: string; permission: Permission };
}) {
  const home = markdown ? await mkdtemp(path.join(tmpdir(), 'opencode-agents-')) : '/home/u';
  if (markdown) {
    await mkdir(path.join(home, '.config/opencode/agent'), { recursive: true });
    await writeFile(path.join(home, '.config/opencode/agent', `${agent}.md`), markdown.text);
  }
  const read = files({ [path.join(home, '.config/opencode/opencode.json')]: file });
  const result = await openCodePersonalApproval(
    { env: { HOME: home, OPENCODE_CONFIG_CONTENT: JSON.stringify(inline), OPENCODE_DISABLE_PROJECT_CONFIG: 'true',
      ...(variable ? { OPENCODE_PERMISSION: JSON.stringify(variable) } : {}) }, cwd: '/work', hostServerName: 'jini' },
    { read: name => name.endsWith('.md') ? readFile(name, 'utf8') : read(name) },
  );
  if (markdown) await rm(home, { recursive: true, force: true });
  const config = written(result);
  const passed = result!.env.OPENCODE_PERMISSION;
  const global = deepMerge(file.permission, config.permission, passed ? JSON.parse(passed) : undefined);
  const switches = Object.fromEntries(Object.entries(file.agent?.[agent ?? '']?.tools ?? {}).map(([key, on]) => [key, on ? 'allow' : 'deny']));
  const own = agent ? deepMerge(
    markdown?.permission, switches,
    file.agent?.[agent]?.permission, config.agent?.[agent]?.permission,
    file.mode?.[agent]?.permission, config.mode?.[agent]?.permission) : {};
  const rules = [...Object.entries(global), ...Object.entries(own)];
  return (tool: string) => {
    const value = rules.findLast(([key]) => matches(tool, key))?.[1] ?? 'ask';
    return typeof value === 'string' ? value : (value as Record<string, string>)['*'];
  };
}

describe('openCodePersonalApproval over existing rules', () => {
  const mcp = { mail: {} };

  it('asks where the person only allows, and keeps every narrower deny', async () => {
    const decision = await decide({ file: { mcp, permission: {
      'mail_*': 'allow', 'mail_purge': 'deny', 'mail_list': 'allow', '*_wipe': 'deny', 'mail_drop_?': { '*': 'deny' } } } });
    expect(['mail_send', 'mail_list', 'mail_purge', 'mail_wipe', 'mail_drop_1', 'bash'].map(decision))
      .toEqual(['ask', 'ask', 'deny', 'deny', 'deny', 'ask']);
  });

  it('does not repeat an allow that reaches past the person\'s servers', async () => {
    const decision = await decide({ file: { mcp, permission: { 'ma*': 'allow' } } });
    expect(['mail_send', 'make'].map(decision)).toEqual(['ask', 'allow']);
  });

  it('asks for what a catch-all deny leaves allowed, and leaves shadowed rules shadowed', async () => {
    const excepted = await decide({ file: { mcp, permission: { '*': 'deny', 'mail_send': 'allow' } } });
    expect(['mail_send', 'mail_read', 'bash'].map(excepted)).toEqual(['ask', 'deny', 'deny']);
    const shadowed = await decide({ file: { mcp, permission: { 'mail_send': 'allow', '*': 'deny' } } });
    expect(shadowed('mail_send')).toBe('deny');
    const reopened = await decide({ file: { mcp, permission: { 'mail_*': 'deny', '*': 'allow' } } });
    expect(reopened('mail_send')).toBe('ask');
  });

  it.each<[string, Record<string, string>, string[], string[]]>([
    ['on its own', { 'ma*': 'allow' }, ['mail_send', 'make'], ['ask', 'allow']],
    ['with a ? in its stem', { 'm?il*': 'allow' }, ['mail_send', 'moil'], ['ask', 'allow']],
    ['with a later deny', { 'ma*': 'allow', 'mail_drop': 'deny' }, ['mail_send', 'mail_drop', 'make'], ['ask', 'deny', 'allow']],
    ['after a server deny', { 'mail_*': 'deny', 'ma*': 'allow' }, ['mail_send', 'make'], ['ask', 'allow']],
    ['twice around a deny', { 'm*': 'allow', 'mail_drop': 'deny', 'ma*': 'allow' }, ['mail_drop', 'make'], ['ask', 'allow']],
  ])('asks over a broad agent allow %s, and leaves other tools allowed', async (_name, permission, tools, expected) => {
    const decision = await decide({ file: { mcp, agent: { build: { permission } } }, agent: 'build' });
    expect(tools.map(decision)).toEqual(expected);
  });

  it('keeps a global deny where an agent allows only some of a server\'s tools', async () => {
    const decision = await decide({ file: { mcp, permission: { mail_drop: 'deny' },
      agent: { build: { permission: { 'm?il_s*': 'allow' } } } }, agent: 'build' });
    expect(decision('mail_drop')).toBe('deny');
  });

  it('asks over a broad allow that follows a catch-all deny', async () => {
    const decision = await decide({ file: { mcp, permission: { '*': 'deny', 'ma*': 'allow' } } });
    expect(['mail_send', 'make', 'bash'].map(decision)).toEqual(['ask', 'allow', 'deny']);
  });

  it.each([
    ['agent rules', { agent: { build: { permission: { 'mail_*': 'allow', 'mail_drop': 'deny' } } } }],
    ['agent catch-all', { agent: { build: { permission: { '*': 'allow', 'mail_drop': 'deny' } } } }],
    ['agent tool switches', { agent: { build: { tools: { 'mail_send': true }, permission: { 'mail_drop': 'deny' } } } }],
    ['mode rules', { mode: { build: { permission: { 'mail_*': 'allow', 'mail_drop': 'deny' } } } }],
  ])('asks over %s that allow, and keeps their denies', async (_name, section) => {
    const decision = await decide({ file: { mcp, ...section }, agent: 'build' });
    expect(['mail_send', 'mail_drop'].map(decision)).toEqual(['ask', 'deny']);
  });

  it('asks over the rules of an agent written as Markdown, whatever its other keys say', async () => {
    // Strict YAML rejects this description; OpenCode accepts it.
    const text = '---\ndescription: Use when: sending\npermission:\n  "mail_*": allow\n  mail_drop: deny\n---\nPrompt\n';
    const decision = await decide({ file: { mcp }, agent: 'sender',
      markdown: { text, permission: { 'mail_*': 'allow', mail_drop: 'deny' } } });
    expect(['mail_send', 'mail_drop'].map(decision)).toEqual(['ask', 'deny']);
  });

  it('writes its rules after an allow in the environment\'s permission variable', async () => {
    const decision = await decide({ file: { mcp, permission: { 'mail_purge': 'deny' } }, variable: { 'mail_send': 'allow' } });
    expect(['mail_send', 'mail_purge'].map(decision)).toEqual(['ask', 'deny']);
  });
});

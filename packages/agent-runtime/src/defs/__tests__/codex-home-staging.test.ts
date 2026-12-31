import { lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { parse } from 'smol-toml';
import { expect, it, vi } from 'vitest';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { codexTurnsOffPersonalConfig, resolveSourceCodexHomeDir, stageCodexHome } from '../codex/home-staging.js';
import { strategiesForDef } from '../../runtime-strategies.js';

const entry = { command: 'host-bridge', args: ['serve'], env: { JINI_RUN_ID: 'blue' } };
const original = 'model = "operator-model"\n[mcp_servers.calendar]\ncommand = "calendar-cli"\n';
const jini = { command: 'host-bridge', args: ['serve'], env: { JINI_RUN_ID: 'blue' } };
const read = ({ path }: { path: string }) => readFile(path, 'utf8');
const write = ({ path, content }: { path: string; content: string }) => writeFile(path, content, 'utf8');

it('drops a quoted operator SQLite path from scratch staging without dropping personal config', async () => {
  const io = ioFixture();
  io.readFile.mockResolvedValue(`"sqlite_home" = "/operator/index"\n${original}`);
  io.writeFile.mockResolvedValue(undefined);
  const staged = await stageCodexHome({ runId: 'scratch', entry, hostEnv: { CODEX_HOME: '/operator' }, io });
  expect(staged.kind).toBe('staged');
  const config = parse(io.writeFile.mock.calls[0]![0].content);
  expect(config).not.toHaveProperty('sqlite_home');
  expect(config).toMatchObject({ model: 'operator-model', mcp_servers: { jini, calendar: { command: 'calendar-cli' } } });
});

it.each([true, false])('keeps native login but never links operator sessions without an app store (inherit user settings: %s)', async userSettings => {
  const source = await mkdtemp(join(tmpdir(), 'codex-home-source-'));
  try {
    await writeFile(join(source, 'config.toml'), original);
    await writeFile(join(source, 'auth.json'), '{"refresh":"old"}');
    await mkdir(join(source, 'sessions'));
    await mkdir(join(source, 'archived_sessions'));
    await writeFile(join(source, 'sessions', 'operator.jsonl'), 'operator only');
    await mkdir(join(source, 'skills'));
    await writeFile(join(source, 'skills', 'operator.md'), 'local only');
    const result = await stageCodexHome({
      runId: '../run/blue', entry, hostEnv: { CODEX_HOME: source }, io: { readFile: read, writeFile: write },
      nativeCapabilities: { userSettings, userMcp: true }, toolApprovalOwner: 'host',
    });
    if (result.kind !== 'staged') throw new Error(result.message);
    const { home } = result;
    try {
      expect(basename(home.path)).toMatch(/^jini-codex-home----run-blue-/);
      expect((await readdir(home.path)).sort()).toEqual([
        '.jini-owner.json', 'archived_sessions', 'auth.json', 'config.toml', 'sessions', ...(userSettings ? ['skills'] : []),
      ]);
      expect((await lstat(join(home.path, 'sessions'))).isSymbolicLink()).toBe(false);
      expect((await lstat(join(home.path, 'archived_sessions'))).isSymbolicLink()).toBe(false);
      expect(await readdir(join(home.path, 'sessions'))).toEqual([]);
      const doc = parse(await readFile(join(home.path, 'config.toml'), 'utf8'));
      // A missing version must still disable the legacy gate without putting it on strict argv.
      expect(doc.features).toEqual(userSettings ? undefined : { skills: false });
      expect(doc.model).toBe(userSettings ? 'operator-model' : undefined);
      expect(doc.mcp_servers).toMatchObject({
        calendar: { command: 'calendar-cli' }, jini: { ...jini, default_tools_approval_mode: 'approve' },
      });
      if (userSettings) expect(await readFile(join(home.path, 'skills', 'operator.md'), 'utf8')).toBe('local only');
      await writeFile(join(home.path, 'auth.json'), '{"refresh":"new"}');
      await writeFile(join(home.path, 'sessions', 'rollout.jsonl'), '{"session":"active"}');
      await writeFile(join(home.path, 'archived_sessions', 'old.jsonl'), '{"session":"archived"}');
    } finally {
      await home.cleanup();
    }
    await expect(readdir(home.path)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(source, 'auth.json'), 'utf8')).toBe('{"refresh":"new"}');
    expect(await readdir(join(source, 'sessions'))).toEqual(['operator.jsonl']);
    expect(await readdir(join(source, 'archived_sessions'))).toEqual([]);
    expect(await readFile(join(source, 'config.toml'), 'utf8')).toBe(original);
  } finally {
    await rm(source, { recursive: true, force: true });
  }
});

it('links an inherited top-level plain file (not only directories) into the staged home', async () => {
  const source = await mkdtemp(join(tmpdir(), 'codex-home-source-'));
  try {
    await writeFile(join(source, 'config.toml'), original);
    await writeFile(join(source, 'auth.json'), '{"refresh":"old"}');
    await writeFile(join(source, 'history.jsonl'), '{"turn":1}\n');
    const result = await stageCodexHome({
      runId: 'green', entry, hostEnv: { CODEX_HOME: source }, io: { readFile: read, writeFile: write },
      nativeCapabilities: { userSettings: true, userMcp: true }, toolApprovalOwner: 'host',
    });
    if (result.kind !== 'staged') throw new Error(result.message);
    const { home } = result;
    try {
      const staged = join(home.path, 'history.jsonl');
      expect((await lstat(staged)).isSymbolicLink()).toBe(true);
      expect(await readlink(staged)).toBe(join(source, 'history.jsonl'));
      await writeFile(staged, '{"turn":2}\n', { flag: 'a' });
    } finally {
      await home.cleanup();
    }
    expect(await readFile(join(source, 'history.jsonl'), 'utf8')).toBe('{"turn":1}\n{"turn":2}\n');
  } finally {
    await rm(source, { recursive: true, force: true });
  }
});

function ioFixture() {
  return {
    readFile: vi.fn(async () => original),
    writeFile: vi.fn(write),
    mkdtemp: vi.fn(async () => '/scratch/staged'),
    removeDir: vi.fn(async () => {}),
    linkSessionStore: vi.fn(async () => {}),
  };
}

it.each(['locked native tools', 'MCP off', 'missing config'] as const)('stages only the bridge with %s', async mode => {
  const io = ioFixture();
  // Success is asserted via the exact destination, a parsed config, and what the real link port is asked to preserve.
  io.writeFile.mockResolvedValue(undefined);
  if (mode === 'missing config') io.readFile.mockRejectedValue(new Error('no config'));
  const result = await stageCodexHome({
    runId: '', entry, hostEnv: { CODEX_HOME: '/operator/home' }, io,
    ...(mode === 'locked native tools' ? { nativeToolAccess: false } : { nativeCapabilities: { userMcp: false } }),
  });
  if (result.kind !== 'staged') throw new Error(result.message);
  expect(io.mkdtemp.mock.calls).toEqual([[{ prefix: 'jini-codex-home-run-' }]]);
  expect(io.readFile.mock.calls).toEqual(mode === 'locked native tools' ? [] : [[{ path: join('/operator/home', 'config.toml') }]]);
  expect(io.writeFile).toHaveBeenCalledTimes(1);
  const [{ path, content }] = io.writeFile.mock.calls[0]!;
  expect(path).toBe(join('/scratch/staged', 'config.toml'));
  expect(parse(content)).toEqual({
    ...(mode === 'MCP off' ? { model: 'operator-model' } : {}),
    mcp_servers: { jini: { ...jini, tool_timeout_sec: 400 } },
  });
  expect(io.linkSessionStore.mock.calls).toEqual([[{ runHome: '/scratch/staged', sourceHome: '/operator/home' },
    { inheritUserConfig: mode !== 'locked native tools' }]]);
  await result.home.cleanup();
  expect(io.removeDir.mock.calls).toEqual([[{ path: '/scratch/staged' }]]);
});

it('refuses malformed source TOML before allocating scratch', async () => {
  const io = ioFixture();
  const { reporter, reports } = createRecordingReporter({ ids: ['ERR-1111-1111-1111-0001'], iso: '2026-01-01T00:00:00.000Z' });
  io.readFile.mockResolvedValue('[mcp_servers.unclosed');
  const path = join('/operator/home', 'config.toml');
  await expect(stageCodexHome({
    runId: 'blue', entry, hostEnv: { CODEX_HOME: '/operator/home' }, io, nativeCapabilities: { userMcp: false },
  }, { reporter })).resolves.toEqual({
    kind: 'refused',
    message: `Codex can't run with 'Your MCP servers' off: The personal configuration is not valid TOML, so its MCP servers cannot be checked. Turn it on in the assistant settings, or choose Claude. (error ERR-1111-1111-1111-0001)`,
  });
  expect(reports).toHaveLength(1);
  expect(io.readFile.mock.calls).toEqual([[{ path }]]);
  expect(io.mkdtemp.mock.calls).toEqual([]);
  expect(io.writeFile.mock.calls).toEqual([]);
  expect(io.linkSessionStore.mock.calls).toEqual([]);
});

it('refuses inline MCP declarations before allocating scratch', async () => {
  const io = ioFixture();
  const { reporter, reports } = createRecordingReporter({ ids: ['ERR-1111-1111-1111-0001'], iso: '2026-01-01T00:00:00.000Z' });
  io.readFile.mockResolvedValue('mcp_servers = { calendar = { command = "calendar-cli" } }');
  await expect(stageCodexHome({
    runId: 'blue', entry, hostEnv: { CODEX_HOME: '/operator/home' }, io, nativeCapabilities: { userMcp: false },
  }, { reporter })).resolves.toEqual({
    kind: 'refused',
    message: 'Codex can\'t run with \'Your MCP servers\' off: Move each inline MCP server declaration into its own [mcp_servers.<name>] table so it can be disabled safely. Turn it on in the assistant settings, or choose Claude. (error ERR-1111-1111-1111-0001)',
  });
  expect(reports).toHaveLength(1);
  expect(io.mkdtemp.mock.calls).toEqual([]);
  expect(io.linkSessionStore.mock.calls).toEqual([]);
});

it('preserves a link failure when cleanup of partial Codex staging also fails', async () => {
  const io = ioFixture();
  const failure = new Error('cannot link sessions');
  io.writeFile.mockResolvedValue(undefined);
  io.linkSessionStore.mockRejectedValue(failure);
  io.removeDir.mockRejectedValue(new Error('cannot remove scratch'));
  await expect(stageCodexHome({ runId: 'blue', entry, hostEnv: { CODEX_HOME: '/operator/home' }, io })).rejects.toBe(failure);
  expect(io.linkSessionStore.mock.calls).toEqual([[{ runHome: '/scratch/staged', sourceHome: '/operator/home' }, { inheritUserConfig: true }]]);
  expect(io.removeDir.mock.calls).toEqual([[{ path: '/scratch/staged' }]]);
});

it('finds the operator home from the parent env and changes only stage-specific child env keys', () => {
  expect(resolveSourceCodexHomeDir({ hostEnv: {} })).toBe(join(homedir(), '.codex'));
  expect(resolveSourceCodexHomeDir({ hostEnv: { CODEX_HOME: '   ' } })).toBe(join(homedir(), '.codex'));
  expect(resolveSourceCodexHomeDir({ hostEnv: { CODEX_HOME: '/operator/home' } })).toBe('/operator/home');
  const env = { CODEX_HOME: '/operator/home', CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'desktop', PATH: '/tools' };
  const home = strategiesForDef({ def: { id: 'test-cli', externalMcpInjection: 'codex-toml' } }).mcpHome!;
  expect(home.buildDelivery({ serverEntry: entry })).toEqual({ kind: 'codex-toml', serverEntry: entry });
  // owner decision 2026-11-30: staging must preserve the person's native skills/plugin environment.
  expect(home.withStagedHome({ env, homeDir: '/scratch/staged' })).toEqual({ ...env, CODEX_HOME: '/scratch/staged' });
  expect(env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE).toBe('desktop');
  expect(env.CODEX_HOME).toBe('/operator/home');
});

it.each([
  [{}, false],
  [{ userMcp: true, userSettings: true }, false],
  [{ userMcp: false, userSettings: true }, true],
  [{ userMcp: true, userSettings: false }, true],
] as const)('requires a staged home for a disabled personal configuration dimension: %j', (nativeCapabilities, expected) => {
  expect(codexTurnsOffPersonalConfig({ nativeCapabilities })).toBe(expected);
});

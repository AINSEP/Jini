import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { parse } from 'smol-toml';
import { afterEach, expect, it } from 'vitest';
import { createNativeAgentRuntime } from '../native-runtime.js';
import { getAgentDef } from '../registry.js';
import { createAgentRuntimeBindings } from '../runtime-port-bindings.js';

const execute = promisify(execFile);
const roots: string[] = [];
const ownerDirs = ['sessions', 'archived_sessions', 'thread-writer-locks', 'skills', 'log'];
const ownerFiles = [
  'session_index.jsonl', 'session_index.jsonl.lock', 'history.jsonl', 'history.jsonl.lock',
  'state_5.sqlite', 'state_5.sqlite-wal', 'state_5.sqlite-shm', 'logs_1.SQLITE.bak', 'codex.log',
];
const ownerConfig = 'model = "personal"\nsqlite_home = "/owner/index"\n[mcp_servers.personal]\ncommand = "personal-tool"\n';
const threadId = '019642f1-c500-7000-8000-000000000001';

afterEach(async () => {
  await Promise.all(roots.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

async function fixture(): Promise<{ sourceHome: string; store: string }> {
  const root = await mkdtemp(join(tmpdir(), 'jini-codex-store-'));
  roots.push(root);
  const sourceHome = join(root, 'custom-codex-home');
  for (const name of ownerDirs) {
    await mkdir(join(sourceHome, name), { recursive: true });
    await writeFile(join(sourceHome, name, 'owner.txt'), name);
  }
  await Promise.all(ownerFiles.map(name => writeFile(join(sourceHome, name), name)));
  await writeFile(join(sourceHome, 'config.toml'), ownerConfig);
  await writeFile(join(sourceHome, 'auth.json'), 'native login');
  return { sourceHome, store: join(root, 'app data', 'codex-state') };
}

function bindings({ sourceHome, store }: { sourceHome: string; store: string }): ReturnType<typeof createAgentRuntimeBindings> {
  const runtime = createNativeAgentRuntime({ env: { CODEX_HOME: sourceHome, CODEX_DISABLE_PLUGINS: '1' } });
  return createAgentRuntimeBindings({ runtime }, { codexSessionStoreDir: store });
}

async function stageRun({ fixture, runId, nativeToolAccess }: {
  fixture: { sourceHome: string; store: string }; runId: string; nativeToolAccess: boolean;
}): Promise<{ path: string; cleanup: () => Promise<void>; argv: string[] }> {
  const bound = bindings(fixture);
  const def = bound.defs.get({ id: 'codex' })!;
  const slot = bound.strategies.for({ def }).mcpHome!;
  // Daemon staging forwards an explicit undefined when no capability overrides were supplied.
  const staged = await slot.stage({ runId, nativeToolAccess, nativeCapabilities: undefined, hostEnv: {},
    entry: { command: 'bridge', args: ['serve'], env: { JINI_RUN_ID: runId } },
    io: {
      readFile: ({ path }) => path === join(fixture.sourceHome, 'config.toml') ? readFile(path, 'utf8') : Promise.reject(new Error('Unexpected Codex config path')),
      writeFile: ({ path, content }) => writeFile(path, content),
      // A regression must fail before the native link seam can modify the machine's actual Codex home.
      linkSessionStore: async () => { throw new Error('Expected the app-owned rollout linker'); },
    },
  });
  if (staged.kind !== 'staged') throw new Error('Expected a staged Codex home');
  const runtimeContext = runId === 'follow-up' ? { resumeSessionId: threadId } : {};
  return { ...staged.home, argv: def.buildArgs({ prompt: 'turn', imagePaths: [] }, { runtimeContext }) };
}

// A fresh fixture process per turn uses real SQLite and resolves only the recorded alias, with no scan fallback.
const fixtureCli = `
const { DatabaseSync } = require('node:sqlite');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const [id, ...argv] = process.argv.slice(1);
const sqliteOverride = argv.find((arg, i) => argv[i - 1] === '-c' && arg.startsWith('sqlite_home='));
const sqlite = JSON.parse(sqliteOverride.slice('sqlite_home='.length));
const db = new DatabaseSync(join(sqlite, 'fixture.sqlite'));
if (argv[1] === 'resume') {
  if (argv.at(-1) !== id) throw new Error('Unexpected native resume ID');
  const row = db.prepare('SELECT path FROM rollouts WHERE id = ?').get(id);
  process.stdout.write(readFileSync(row.path, 'utf8'));
} else {
  db.exec('CREATE TABLE rollouts (id TEXT PRIMARY KEY, path TEXT NOT NULL)');
  const path = join(process.env.CODEX_HOME, 'sessions', id + '.jsonl');
  writeFileSync(path, id);
  db.prepare('INSERT INTO rollouts VALUES (?, ?)').run(id, path);
  process.stdout.write(id);
}
db.close();
`;

async function fixtureTurn({ path, argv }: { path: string; argv: string[] }): Promise<string> {
  const { stdout } = await execute(process.execPath, ['-e', fixtureCli, '--', threadId, ...argv], {
    env: { ...process.env, CODEX_HOME: path },
  });
  return stdout;
}

it('shares private rollouts and SQLite across scratch cleanup and a fresh process', async () => {
  const seeded = await fixture();
  const first = await stageRun({ fixture: seeded, runId: 'first', nativeToolAccess: false });
  await expect(fixtureTurn(first)).resolves.toBe(threadId);
  await writeFile(join(first.path, 'archived_sessions', 'archived.jsonl'), 'archive');
  await first.cleanup();
  await first.cleanup();
  const next = await stageRun({ fixture: seeded, runId: 'follow-up', nativeToolAccess: true });
  expect(next.path).not.toBe(first.path);
  const sqlite = join(seeded.store, 'sqlite');
  if (process.platform !== 'win32') expect((await lstat(sqlite)).mode & 0o777).toBe(0o700);
  for (const turn of [first, next]) {
    expect(dirname(turn.path)).toBe(join(seeded.store, 'run-homes'));
    const key = `sqlite_home=${JSON.stringify(sqlite)}`;
    expect(turn.argv.slice(turn.argv.indexOf(key) - 1, turn.argv.indexOf(key) + 1)).toEqual(['-c', key]);
  }
  expect(first.argv.slice(0, 2)).toEqual(['exec', '--json']);
  expect(next.argv.slice(0, 2)).toEqual(['exec', 'resume']);
  expect((await readdir(first.path)).sort()).toEqual(['archived_sessions', 'sessions']);
  await expect(fixtureTurn(next)).resolves.toBe(threadId);
  await expect(readFile(join(next.path, 'sessions', `${threadId}.jsonl`), 'utf8')).resolves.toBe(threadId);
  await expect(readFile(join(next.path, 'archived_sessions', 'archived.jsonl'), 'utf8')).resolves.toBe('archive');
  await next.cleanup();
  expect((await readdir(next.path)).sort()).toEqual(['archived_sessions', 'sessions']);
  expect(await readdir(sqlite)).toEqual(['fixture.sqlite']);
});

it.each([false, true])('links native auth from the host CODEX_HOME and only permitted settings (native tools: %s)', async nativeToolAccess => {
  const seeded = await fixture();
  // Parity passes a child env without CODEX_HOME. Staging must still find the host login and config.
  const staged = await stageRun({ fixture: seeded, runId: 'settings', nativeToolAccess });
  expect((await readdir(staged.path)).sort()).toEqual([
    'archived_sessions', 'auth.json', 'config.toml', 'sessions', ...(nativeToolAccess ? ['skills'] : []),
  ]);
  expect(await readlink(join(staged.path, 'auth.json'))).toBe(join(seeded.sourceHome, 'auth.json'));
  expect(await readFile(join(staged.path, 'auth.json'), 'utf8')).toBe('native login');
  const config = parse(await readFile(join(staged.path, 'config.toml'), 'utf8'));
  expect(config.model).toBe(nativeToolAccess ? 'personal' : undefined);
  expect(config.mcp_servers).toMatchObject({ jini: { command: 'bridge', env: { JINI_RUN_ID: 'settings' } } });
  if (nativeToolAccess) {
    expect(config.mcp_servers).toHaveProperty('personal');
    expect(await readFile(join(staged.path, 'skills', 'owner.txt'), 'utf8')).toBe('skills');
  } else expect(Object.keys(config.mcp_servers as object)).toEqual(['jini']);
  await writeFile(join(staged.path, 'sessions', 'app-only.jsonl'), 'app-only');
  await writeFile(join(staged.path, 'scratch.log'), 'transient');
  await staged.cleanup();
  expect((await readdir(staged.path)).sort()).toEqual(['archived_sessions', 'sessions']);
  expect(await readFile(join(seeded.store, 'sessions', 'app-only.jsonl'), 'utf8')).toBe('app-only');
  expect(await readFile(join(seeded.sourceHome, 'auth.json'), 'utf8')).toBe('native login');
  expect(await readFile(join(seeded.sourceHome, 'config.toml'), 'utf8')).toBe(ownerConfig);
  for (const name of ownerDirs) expect(await readdir(join(seeded.sourceHome, name))).toEqual(['owner.txt']);
  for (const name of ownerFiles) expect(await readFile(join(seeded.sourceHome, name), 'utf8')).toBe(name);
});

it('adds the quoted SQLite override to both definition paths without changing non-Codex agents', () => {
  const store = resolve('app "quoted"\\path', 'codex-state');
  const runtime = createNativeAgentRuntime({ env: { CODEX_DISABLE_PLUGINS: '1' } });
  const port = createAgentRuntimeBindings({ runtime }, { codexSessionStoreDir: store });
  const baseline = createAgentRuntimeBindings({ runtime });
  const input = { prompt: 'hello', imagePaths: [] };
  const raw = getAgentDef({ id: 'codex' })!;
  for (const def of [port.defs.get({ id: 'codex' })!, port.defs.bind({ def: raw })]) {
    const args = def.buildArgs(input, { runtimeContext: { resumeSessionId: threadId } });
    const override = args.at(-2)!;
    expect(args.slice(-3)).toEqual(['-c', `sqlite_home=${JSON.stringify(join(store, 'sqlite'))}`, threadId]);
    expect(parse(override).sqlite_home).toBe(join(store, 'sqlite'));
    expect(args).toContain('--disable');
  }
  const claude = port.defs.get({ id: 'claude' })!;
  expect(claude.buildArgs(input)).toEqual(baseline.defs.get({ id: 'claude' })!.buildArgs(input));
  expect(port.strategies.for({ def: claude })).toEqual(baseline.strategies.for({ def: claude }));
  expect(baseline.defs.get({ id: 'codex' })!.buildArgs(input).join(' ')).not.toContain('sqlite_home');
});

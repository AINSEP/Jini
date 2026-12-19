import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { parse } from 'smol-toml';
import { afterEach, expect, it, onTestFinished } from 'vitest';
import { createNativeAgentRuntime } from '../native-runtime.js';
import { getAgentDef } from '../registry.js';
import { createAgentRuntimeBindings } from '../runtime-port-bindings.js';

const execute = promisify(execFile);
// Vitest's transformed import.meta lacks resolve; the child needs a native module URL.
const fixtureTomlParser = pathToFileURL(createRequire(import.meta.url).resolve('smol-toml')).href;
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
}, { bound = bindings(fixture), resume = runId === 'follow-up', daemonUrl }: {
  bound?: ReturnType<typeof bindings>; resume?: boolean; daemonUrl?: string;
} = {}): Promise<{ path: string; cleanup: () => Promise<void>; argv: string[] }> {
  const def = bound.defs.get({ id: 'codex' })!;
  const slot = bound.strategies.for({ def }).mcpHome!;
  // Daemon staging forwards an explicit undefined when no capability overrides were supplied.
  const staged = await slot.stage({ runId, nativeToolAccess, nativeCapabilities: undefined, hostEnv: {},
    entry: { command: 'bridge', args: ['serve'], env: { JINI_RUN_ID: runId,
      ...(daemonUrl ? { JINI_DAEMON_URL: daemonUrl, JINI_DAEMON_TOKEN: `fixture-token-${runId}` } : {}) } },
    io: {
      readFile: ({ path }) => path === join(fixture.sourceHome, 'config.toml') ? readFile(path, 'utf8') : Promise.reject(new Error('Unexpected Codex config path')),
      writeFile: ({ path, content }) => writeFile(path, content),
      // A regression must fail before the native link seam can modify the machine's actual Codex home.
      linkSessionStore: async () => { throw new Error('Expected the app-owned rollout linker'); },
    },
  });
  if (staged.kind !== 'staged') throw new Error('Expected a staged Codex home');
  const runtimeContext = resume ? { resumeSessionId: threadId } : {};
  return { ...staged.home, argv: def.buildArgs({ prompt: 'turn', imagePaths: [] }, { runtimeContext }) };
}

// A fresh fixture process per turn uses real SQLite and resolves only the recorded alias, with no scan fallback.
const fixtureCli = `
const { DatabaseSync } = require('node:sqlite');
const { readFileSync, readdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const [id, ...argv] = process.argv.slice(1);
const home = process.env.CODEX_HOME;
if (readdirSync(join(home, 'archived_sessions')).some(name => name.startsWith('owner-'))) {
  throw new Error('Native launcher saw the operator archive');
}
const sqliteOverride = argv.find((arg, i) => argv[i - 1] === '-c' && arg.startsWith('sqlite_home='));
const sqlite = JSON.parse(sqliteOverride.slice('sqlite_home='.length));
const db = new DatabaseSync(join(sqlite, 'fixture.sqlite'));
if (argv[1] === 'resume') {
  if (argv.at(-1) !== id) throw new Error('Unexpected native resume ID');
  const row = db.prepare('SELECT path FROM rollouts WHERE id = ?').get(id);
  const thread = readFileSync(row.path, 'utf8');
  if (process.env.JINI_FIXTURE_TOML_PARSER) {
    const config = readFileSync(join(home, 'config.toml'), 'utf8');
    import(process.env.JINI_FIXTURE_TOML_PARSER).then(async ({ parse }) => {
      const env = parse(config).mcp_servers.jini.env;
      const answer = await fetch(env.JINI_DAEMON_URL + '/api/delegated-tool-calls', {
        method: 'POST', headers: { authorization: 'Bearer ' + env.JINI_DAEMON_TOKEN, 'content-type': 'application/json' },
        body: JSON.stringify({ runId: env.JINI_RUN_ID, toolId: 'fixture.scope_probe', input: {} }),
      });
      if ((await answer.json()).scope !== env.JINI_RUN_ID || !answer.ok) throw new Error('Run bridge rejected resume');
      process.stdout.write(thread);
    });
  } else process.stdout.write(thread);
} else {
  db.exec('CREATE TABLE rollouts (id TEXT PRIMARY KEY, path TEXT NOT NULL)');
  const path = join(process.env.CODEX_HOME, 'sessions', id + '.jsonl');
  writeFileSync(path, id);
  db.prepare('INSERT INTO rollouts VALUES (?, ?)').run(id, path);
  process.stdout.write(id);
}
db.close();
`;

async function fixtureTurn({ path, argv }: { path: string; argv: string[] }, { callback = false }: { callback?: boolean } = {}): Promise<string> {
  const { stdout } = await execute(process.execPath, ['-e', fixtureCli, '--', threadId, ...argv], {
    env: { ...process.env, CODEX_HOME: path, JINI_FIXTURE_TOML_PARSER: callback ? fixtureTomlParser : undefined },
  });
  return stdout;
}

async function fixtureRunBridge() {
  const calls: Array<{ authorization: string | undefined; body: unknown }> = [];
  const server = createServer((request, response) => {
    let raw = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => { raw += chunk; });
    request.on('end', () => {
      const body = JSON.parse(raw) as { runId: string; toolId: string };
      calls.push({ authorization: request.headers.authorization, body });
      const authorized = ['second', 'third'].includes(body.runId)
        && request.headers.authorization === `Bearer fixture-token-${body.runId}`;
      const matched = request.url === '/api/delegated-tool-calls' && request.method === 'POST' && body.toolId === 'fixture.scope_probe';
      response.writeHead(authorized && matched ? 200 : 403, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ scope: authorized && matched ? body.runId : null }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  onTestFinished(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected loopback bridge address');
  return { daemonUrl: `http://127.0.0.1:${address.port}`, calls };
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

it('stages an isolated profile with independent native login and supports two overlapping locked resumes after restart', async () => {
  const seeded = await fixture();
  const { daemonUrl, calls } = await fixtureRunBridge();
  const authHome = join(dirname(seeded.sourceHome), 'separate-login');
  await mkdir(authHome);
  await writeFile(join(authHome, 'auth.json'), 'separate native login');
  const archive = join(seeded.sourceHome, 'archived_sessions');
  await Promise.all(Array.from({ length: 256 }, (_, i) => writeFile(join(archive, `owner-${i}.jsonl`), 'unrelated archive')));
  const bindProfile = () => createAgentRuntimeBindings({ runtime: createNativeAgentRuntime({ env: { CODEX_HOME: seeded.sourceHome } }, {
    codex: { profileState: { directory: seeded.store, authHome } },
  }) });
  const first = await stageRun({ fixture: seeded, runId: 'first', nativeToolAccess: false }, { bound: bindProfile(), daemonUrl });
  await expect(fixtureTurn(first)).resolves.toBe(threadId);
  const rotated = join(authHome, 'auth.next');
  await writeFile(rotated, 'CLI rotated login');
  await rename(rotated, await realpath(join(first.path, 'auth.json')));
  await first.cleanup();
  const restarted = bindProfile();
  const resumes = await Promise.all(['second', 'third'].map(runId => stageRun(
    { fixture: seeded, runId, nativeToolAccess: false }, { bound: restarted, resume: true, daemonUrl },
  )));
  expect(new Set([first.path, ...resumes.map(turn => turn.path)]).size).toBe(3);
  await expect(Promise.all(resumes.map(turn => fixtureTurn(turn, { callback: true })))).resolves.toEqual([threadId, threadId]);
  expect(calls).toHaveLength(2);
  expect(calls).toEqual(expect.arrayContaining(['second', 'third'].map(runId => ({
    authorization: `Bearer fixture-token-${runId}`, body: { runId, toolId: 'fixture.scope_probe', input: {} },
  }))));
  for (const [index, turn] of resumes.entries()) {
    const config = parse(await readFile(join(turn.path, 'config.toml'), 'utf8'));
    expect(config).toMatchObject({ sqlite_home: join(seeded.store, 'sqlite'), cli_auth_credentials_store: 'file',
      mcp_servers: { jini: { env: { JINI_RUN_ID: ['second', 'third'][index] } } } });
    expect(turn.argv.some(arg => arg.startsWith('cli_auth_credentials_store='))).toBe(false);
    expect(Object.keys(config.mcp_servers as object)).toEqual(['jini']);
    expect(await readlink(join(turn.path, 'archived_sessions'))).toBe(join(seeded.store, 'archived_sessions'));
    expect(await readdir(join(turn.path, 'archived_sessions'))).toEqual([]);
    expect(await readFile(join(turn.path, 'auth.json'), 'utf8')).toBe('CLI rotated login');
    expect(await readlink(join(turn.path, 'auth.lock'))).toBe(join(authHome, 'auth.lock'));
    await turn.cleanup();
    expect((await readdir(turn.path)).sort()).toEqual(['archived_sessions', 'sessions']);
  }
  expect(await readFile(join(seeded.sourceHome, 'auth.json'), 'utf8')).toBe('native login');
  expect(await readdir(archive)).toHaveLength(257);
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

it('derives the store from the host data root and prefers an explicit store override', async () => {
  const { store, sourceHome } = await fixture();
  const appDataDir = dirname(store);
  const runtime = createNativeAgentRuntime({ env: { CODEX_HOME: sourceHome } }, { appDataDir });
  const custom = join(appDataDir, 'custom-state');
  for (const [bindings, expected] of [
    [createAgentRuntimeBindings({ runtime }), store],
    [createAgentRuntimeBindings({ runtime }, { codexSessionStoreDir: custom }), custom],
  ] as const) {
    const def = bindings.defs.get({ id: 'codex' })!;
    expect(def.buildArgs({ prompt: 'turn', imagePaths: [] })).toContain(`sqlite_home=${JSON.stringify(join(expected, 'sqlite'))}`);
    expect(bindings.strategies.for({ def }).mcpHome?.stageWithoutBridge).toBeTypeOf('function');
  }
});

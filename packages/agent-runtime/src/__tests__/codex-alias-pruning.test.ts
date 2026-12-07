import { mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createNativeAgentRuntime } from '../native-runtime.js';
import { createAgentRuntimeBindings } from '../runtime-port-bindings.js';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'jini-alias-prune-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'native-home');
  const store = join(root, 'private-state');
  const homes = join(store, 'run-homes');
  const sqlite = join(store, 'sqlite');
  await Promise.all([source, homes, sqlite, join(store, 'sessions'), join(store, 'archived_sessions')].map(path => mkdir(path, { recursive: true })));
  await writeFile(join(source, 'auth.json'), 'native auth');
  const runtime = createNativeAgentRuntime({ env: { CODEX_HOME: source } });
  const bindings = createAgentRuntimeBindings({ runtime }, { codexSessionStoreDir: store });
  const def = bindings.defs.get({ id: 'codex' })!;
  const slot = bindings.strategies.for({ def }).mcpHome!;
  const stage = async () => {
    const result = await slot.stageWithoutBridge!({ runId: 'turn', hostEnv: {}, nativeToolAccess: false, io: {
      readFile: ({ path }) => readFile(path, 'utf8'), writeFile: ({ path, content }) => writeFile(path, content),
    } });
    if (result.kind !== 'staged') throw new Error('Expected a staged home');
    return result.home;
  };
  return { source, store, homes, sqlite, stage };
}

async function makeAlias({ path, store }: { path: string; store: string }, { age = true, active = false } = {}): Promise<void> {
  await mkdir(path, { recursive: true });
  for (const name of ['sessions', 'archived_sessions']) await symlink(join(store, name), join(path, name), 'junction');
  if (active) await writeFile(join(path, 'config.toml'), 'active');
  if (age) await utimes(path, 1, 1);
}

function index({ path, rollout }: { path: string; rollout: string }): void {
  const db = new DatabaseSync(path);
  try {
    db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL)');
    db.prepare('INSERT INTO threads VALUES (?, ?)').run('thread', rollout);
  } finally { db.close(); }
}

it('prunes only old, unreferenced rollout aliases inside the app store', async () => {
  const { source, store, homes, sqlite, stage } = await fixture();
  const prunable = 'jini-codex-home-stale-AbCd12';
  const indexed = 'jini-codex-home-used-AbCd12';
  const fresh = 'jini-codex-home-fresh-AbCd12';
  const active = 'jini-codex-home-active-AbCd12';
  const external = join(source, 'jini-codex-home-native-AbCd12');
  const redirect = 'jini-codex-home-redirect-AbCd12';
  const unrelated = 'not-a-run-home';
  for (const name of [prunable, indexed, unrelated]) await makeAlias({ path: join(homes, name), store });
  await makeAlias({ path: join(homes, fresh), store }, { age: false });
  await makeAlias({ path: join(homes, active), store }, { active: true });
  await makeAlias({ path: external, store });
  await symlink(external, join(homes, redirect), 'junction');
  await writeFile(join(store, 'archived_sessions', 'rollout.jsonl'), 'resumable');
  const rollout = join(homes, indexed, 'archived_sessions', 'rollout.jsonl');
  index({ path: join(sqlite, 'state_5.sqlite'), rollout });

  const home = await stage();
  await home.cleanup();
  expect((await readdir(homes)).sort()).toEqual([indexed, fresh, active, redirect, unrelated, basename(home.path)].sort());
  await expect(readFile(rollout, 'utf8')).resolves.toBe('resumable');
  expect((await readdir(external)).sort()).toEqual(['archived_sessions', 'sessions']);
});

it('limits each sweep and makes progress on later batches', async () => {
  const { store, homes, sqlite, stage } = await fixture();
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  onTestFinished(() => clock.mockRestore());
  await Promise.all(Array.from({ length: 48 }, (_, n) =>
    makeAlias({ path: join(homes, `jini-codex-home-stale-${String(n).padStart(6, '0')}`), store })));
  index({ path: join(sqlite, 'state_5.sqlite'), rollout: join(store, 'sessions', 'existing.jsonl') });

  const first = await stage();
  await first.cleanup();
  const left = () => readdir(homes).then(names => names.filter(name => name.includes('-stale-')).length);
  expect(await left()).toBeGreaterThanOrEqual(16);
  expect(await left()).toBeLessThan(48);
  for (const i of [1, 2]) {
    clock.mockReturnValue(now + i * 60_000);
    await (await stage()).cleanup();
  }
  expect(await left()).toBe(0);
});

it('keeps aliases when the state index schema cannot prove that they are unused', async () => {
  const { store, homes, sqlite, stage } = await fixture();
  const alias = join(homes, 'jini-codex-home-unverified-AbCd12');
  await makeAlias({ path: alias, store });
  const db = new DatabaseSync(join(sqlite, 'state_5.sqlite'));
  db.exec('CREATE TABLE unknown_state (id TEXT)');
  db.close();

  await (await stage()).cleanup();
  expect((await readdir(alias)).sort()).toEqual(['archived_sessions', 'sessions']);
});

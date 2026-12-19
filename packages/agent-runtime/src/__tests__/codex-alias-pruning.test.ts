import { mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { expect, it, onTestFinished, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import { createNativeAgentRuntime } from '../native-runtime.js';
import { createAgentRuntimeBindings } from '../runtime-port-bindings.js';

vi.mock('node:fs/promises', async (original) => {
  const api = await original<typeof fs>();
  return { ...api, readdir: vi.fn(api.readdir), opendir: vi.fn(async (...args: Parameters<typeof fs.opendir>) => {
    const dir = await api.opendir(...args);
    vi.spyOn(dir, 'read');
    return dir;
  }) };
});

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
  expect(vi.mocked(fs.readdir).mock.calls.some(([path]) => path === homes)).toBe(false);
  const scan = vi.mocked(fs.opendir).mock.calls.findIndex(([path]) => path === homes);
  expect(scan).toBeGreaterThanOrEqual(0);
  const dir = await vi.mocked(fs.opendir).mock.results[scan]!.value;
  expect(vi.mocked(dir.read).mock.calls.length).toBeGreaterThan(0);
  expect(vi.mocked(dir.read).mock.calls.length).toBeLessThanOrEqual(32);
  const left = () => readdir(homes).then(names => names.filter(name => name.includes('-stale-')).length);
  expect(await left()).toBeGreaterThanOrEqual(16);
  expect(await left()).toBeLessThan(48);
  for (const i of [1, 2]) {
    clock.mockReturnValue(now + i * 60_000);
    await (await stage()).cleanup();
  }
  expect(await left()).toBe(0);
});

it('resumes bounded scans across SQLite writes and keeps aliases added behind the cursor', async () => {
  const { store, homes, sqlite, stage } = await fixture();
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  onTestFinished(() => clock.mockRestore());
  const stale = join(homes, 'jini-codex-home-stale-AbCd12');
  const indexed = join(homes, 'jini-codex-home-indexed-AbCd12');
  const updated = join(homes, 'jini-codex-home-updated-AbCd12');
  await makeAlias({ path: stale, store });
  await makeAlias({ path: indexed, store });
  await makeAlias({ path: updated, store });
  const dbPath = join(sqlite, 'state_5.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT NOT NULL);
    WITH RECURSIVE rows(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM rows WHERE n < 300)
    INSERT INTO threads SELECT n, '/another/rollout.jsonl' FROM rows;`);
  db.prepare('INSERT INTO threads VALUES (?, ?)').run('indexed', join(indexed, 'sessions', 'rollout.jsonl'));
  db.close();

  const readRows = vi.spyOn(StatementSync.prototype, 'all');
  onTestFinished(() => readRows.mockRestore());
  await (await stage()).cleanup();
  expect(readRows.mock.calls).toEqual([[128]]);
  expect(readRows.mock.results[0]?.value).toHaveLength(128);
  expect(await readdir(stale)).toHaveLength(2);
  const writer = new DatabaseSync(dbPath);
  writer.prepare("UPDATE threads SET rollout_path = ? WHERE id = '1'").run(join(updated, 'sessions', 'rollout.jsonl'));
  writer.close();
  for (const step of [1, 2]) {
    // A busy index can change between every page, including a row the cursor already passed.
    const writer = new DatabaseSync(dbPath);
    try { writer.prepare("UPDATE threads SET rollout_path = ? WHERE id = '2'").run(`/another/${step}.jsonl`); }
    finally { writer.close(); }
    clock.mockReturnValue(now + step * 60_000);
    await (await stage()).cleanup();
  }
  const pass = [[128], [128n, 128], [256n, 128]];
  expect(readRows.mock.calls).toEqual([...pass, ...pass]);
  await expect(readdir(stale)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readdir(indexed)).toHaveLength(2);
  expect(await readdir(updated)).toHaveLength(2);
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

it('scans each stable state database once for a batch of aliases', async () => {
  const { store, homes, sqlite, stage } = await fixture();
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare');
  onTestFinished(() => { clock.mockRestore(); prepare.mockRestore(); });
  const aliases = Array.from({ length: 18 }, (_, i) => `jini-codex-home-batch-${String(i).padStart(6, '0')}`);
  for (const name of aliases) await makeAlias({ path: join(homes, name), store });
  const [retained] = aliases;
  index({ path: join(sqlite, 'state_5.sqlite'), rollout: '/other/rollout.jsonl' });
  index({ path: join(sqlite, 'state_6.sqlite'), rollout: join(homes, retained!, 'sessions', 'rollout.jsonl') });

  await (await stage()).cleanup();
  clock.mockReturnValue(now + 60_000);
  await (await stage()).cleanup();

  const selects = prepare.mock.calls.map(([sql]) => sql).filter(sql => /\bFROM threads\b/.test(sql));
  expect(selects).toHaveLength(2);
  expect(selects.every(sql => sql.includes('ORDER BY rowid LIMIT ?'))).toBe(true);
  expect((await readdir(homes)).filter(name => aliases.includes(name))).toEqual([retained]);
});

it('prunes the rest of the batch when an alias vanishes before the final inspection', async () => {
  const { store, homes, sqlite, stage } = await fixture();
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  onTestFinished(() => clock.mockRestore());
  const vanished = join(homes, 'jini-codex-home-vanished-AbCd12');
  const stale = join(homes, 'jini-codex-home-stale-AbCd12');
  for (const path of [vanished, stale]) await makeAlias({ path, store });
  for (const version of [5, 6]) {
    index({ path: join(sqlite, `state_${version}.sqlite`), rollout: '/other/rollout.jsonl' });
  }

  await (await stage()).cleanup();
  expect(await readdir(stale)).toHaveLength(2);
  await rm(vanished, { recursive: true });
  clock.mockReturnValue(now + 60_000);
  await (await stage()).cleanup();

  await expect(readdir(stale)).rejects.toMatchObject({ code: 'ENOENT' });
});

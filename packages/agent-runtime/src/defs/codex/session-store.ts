import { mkdir, mkdtemp, readdir, rm, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { CodexHomeIo } from './contracts.js';
import { CODEX_HOME_ENV, type stageCodexHome } from './home-staging.js';

const rollouts: readonly string[] = ['sessions', 'archived_sessions'];

type Stage = typeof stageCodexHome;

export interface CodexSessionStore {
  readonly sqliteHome: string;
  wrapStage(required: { stage: Stage }): Stage;
}

async function linkPersonalSettings({ runHome, sourceHome, privateEntries }: {
  runHome: string; sourceHome: string; privateEntries: ReadonlySet<string>;
}): Promise<void> {
  const entries = await readdir(sourceHome, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []; // Let Codex report a missing native login.
    throw error;
  });
  for (const entry of entries) {
    if (privateEntries.has(entry.name) || /\.sqlite(?:$|[-.])/i.test(entry.name)) continue;
    // Native text logs aren't personal config either. The staged home can keep its own logs.
    if (entry.name === 'log' || entry.name === 'logs' || /\.log(?:$|[-.])/i.test(entry.name)) continue;
    await symlink(resolve(sourceHome, entry.name), join(runHome, entry.name), entry.isDirectory() ? 'junction' : 'file');
  }
}

async function linkSessionStore({ runHome, sourceHome, store, privateEntries }: {
  runHome: string; sourceHome: string; store: string; privateEntries: ReadonlySet<string>;
},
  { inheritUserConfig = true, authHome = sourceHome, shareAuthLock = false }: {
    inheritUserConfig?: boolean; authHome?: string | undefined; shareAuthLock?: boolean;
  } = {},
): Promise<void> {
  // Keep the native login refreshable, but point both rollout directories at the app, not the login's home.
  for (const name of rollouts) {
    const target = join(store, name);
    await mkdir(target, { recursive: true, mode: 0o700 });
    await symlink(target, join(runHome, name), 'junction');
  }
  await symlink(resolve(authHome, 'auth.json'), join(runHome, 'auth.json'), 'file');
  // Native file refresh coordinates across processes through this lock, not through the rollout index.
  if (shareAuthLock) await symlink(resolve(authHome, 'auth.lock'), join(runHome, 'auth.lock'), 'file');
  if (inheritUserConfig) await linkPersonalSettings({ runHome, sourceHome, privateEntries });
}

/** Remove run credentials first, but keep the alias paths Codex records in SQLite usable after cleanup. */
async function retainRolloutLinks({ runHome }: { runHome: string }): Promise<void> {
  await rm(join(runHome, 'config.toml'), { force: true });
  const names = await readdir(runHome);
  await Promise.all(names.filter(name => !rollouts.includes(name))
    .map(name => rm(join(runHome, name), { recursive: true, force: true })));
}

function withSourceHome({ hostEnv, sourceHome }: { hostEnv: NodeJS.ProcessEnv; sourceHome: string | undefined }): NodeJS.ProcessEnv {
  // Some hosts call the slot with the filtered child env, which doesn't keep the login's CODEX_HOME.
  if (hostEnv[CODEX_HOME_ENV]?.trim() || !sourceHome?.trim()) return hostEnv;
  return { ...hostEnv, [CODEX_HOME_ENV]: sourceHome };
}

function sessionStoreIo({ store, runHomes, sqliteHome }: { store: string; runHomes: string; sqliteHome: string },
  { authHome, shareAuthLock = false }: { authHome?: string | undefined; shareAuthLock?: boolean } = {},
): Pick<CodexHomeIo, 'mkdtemp' | 'removeDir' | 'linkSessionStore'> {
  // Personal settings may link back to the login home, but run state must stay app-owned.
  const privateEntries = new Set([...rollouts, 'config.toml', 'auth.json', 'session_index.jsonl', 'session_index.jsonl.lock',
    'history.jsonl', 'history.jsonl.lock', 'thread-writer-locks']);
  if (shareAuthLock) privateEntries.add('auth.lock');
  return {
    mkdtemp: async ({ prefix }) => {
      await mkdir(store, { recursive: true, mode: 0o700 });
      await mkdir(runHomes, { recursive: true, mode: 0o700 });
      await mkdir(sqliteHome, { recursive: true, mode: 0o700 });
      return mkdtemp(join(runHomes, prefix));
    },
    // Failed staging never produced an indexed path. Remove its whole home using the same filesystem as mkdtemp.
    removeDir: ({ path }) => rm(path, { recursive: true, force: true }),
    linkSessionStore: (paths, optional) => linkSessionStore({ ...paths, store, privateEntries }, { ...optional, authHome, shareAuthLock }),
  };
}

/** Compose one app-owned index and rollout store, with a fresh MCP home for every launch. */
export function createCodexSessionStore({ dir, hostEnv }: { dir: string; hostEnv: NodeJS.ProcessEnv },
  { profileConfig = false, authHome }: { profileConfig?: boolean; authHome?: string | undefined } = {},
): CodexSessionStore {
  const store = resolve(dir);
  const sqliteHome = join(store, 'sqlite');
  const io = sessionStoreIo({ store, sqliteHome, runHomes: join(store, 'run-homes') }, { authHome, shareAuthLock: profileConfig });
  const sourceHome = hostEnv[CODEX_HOME_ENV];
  const profile = profileConfig ? { sqliteHome, fileAuth: authHome !== undefined } : undefined;
  return {
    sqliteHome,
    wrapStage: ({ stage }) => async (input, optional = {}) => {
      const result = await stage({ ...input, hostEnv: withSourceHome({ hostEnv: input.hostEnv, sourceHome }), io: { ...input.io, ...io }, profile }, optional);
      if (result.kind !== 'staged') return result;
      const { path } = result.home;
      return { ...result, home: { path, cleanup: () => retainRolloutLinks({ runHome: path }) } };
    },
  };
}

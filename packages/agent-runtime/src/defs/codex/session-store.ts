import { lstat, mkdir, mkdtemp, readdir, realpath, rm, symlink } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { absentWhen } from '@jini-ai/core/errors/idioms';
import type { CodexHomeIo } from './contracts.js';
import { CODEX_HOME_ENV, resolveSourceCodexHomeDir, type stageCodexHome } from './home-staging.js';
import { CODEX_ROLLOUT_DIRS, createRolloutAliasPruner } from './rollout-aliases.js';

const rollouts: readonly string[] = CODEX_ROLLOUT_DIRS;

type Stage = typeof stageCodexHome;
type StorePaths = Parameters<typeof createRolloutAliasPruner>[0];

class CodexStorePathError extends Error {}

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
    await symlink(join(store, name), join(runHome, name), 'junction');
  }
  await symlink(resolve(authHome, 'auth.json'), join(runHome, 'auth.json'), 'file');
  // Native file refresh coordinates across processes through this lock, not through the rollout index.
  if (shareAuthLock) await symlink(resolve(authHome, 'auth.lock'), join(runHome, 'auth.lock'), 'file');
  if (inheritUserConfig) await linkPersonalSettings({ runHome, sourceHome, privateEntries });
}

/** Remove run credentials first, but keep the alias paths Codex records in SQLite usable after cleanup. */
async function retainRolloutLinks({ runHome }: { runHome: string }): Promise<void> {
  await rm(join(runHome, 'config.toml'), { force: true });
  const names = await absentWhen({ work: () => readdir(runHome), codes: ['ENOENT'], kinds: [] });
  await Promise.all((names ?? []).filter(name => !rollouts.includes(name))
    .map(name => rm(join(runHome, name), { recursive: true, force: true })));
}

function withSourceHome({ hostEnv, sourceHome }: { hostEnv: NodeJS.ProcessEnv; sourceHome: string | undefined }): NodeJS.ProcessEnv {
  // Some hosts call the slot with the filtered child env, which doesn't keep the login's CODEX_HOME.
  if (hostEnv[CODEX_HOME_ENV]?.trim() || !sourceHome?.trim()) return hostEnv;
  return { ...hostEnv, [CODEX_HOME_ENV]: sourceHome };
}

function isInNativeHome({ store, sourceHome }: { store: string; sourceHome: string }): boolean {
  const path = relative(sourceHome, store);
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

async function createPrivateStore({ store, runHomes, sqliteHome, sourceHome }: StorePaths & { sourceHome: string }): Promise<void> {
  const homes = await Promise.all([sourceHome, resolveSourceCodexHomeDir({ hostEnv: {} })].map(async path =>
    (await absentWhen({ work: () => realpath(path), codes: ['ENOENT'], kinds: [] })) ?? resolve(path)));
  if (homes.some(sourceHome => isInNativeHome({ store, sourceHome }))) {
    throw new CodexStorePathError('Choose an app-private Codex state directory outside the native login home.');
  }
  await mkdir(store, { recursive: true, mode: 0o700 });
  const realStore = await realpath(store);
  if (homes.some(sourceHome => isInNativeHome({ store: realStore, sourceHome }))) {
    throw new CodexStorePathError('Choose an app-private Codex state directory outside the native login home.');
  }
  // A redirected state directory could put native history back into the scan or let pruning leave the store.
  await Promise.all([runHomes, sqliteHome, ...rollouts.map(name => join(store, name))].map(async path => {
    await mkdir(path, { recursive: true, mode: 0o700 });
    if (!(await lstat(path)).isDirectory()) throw new CodexStorePathError('Use real directories for the app-private Codex state, not links.');
  }));
}

function sessionStoreIo({ store, runHomes, sqliteHome, sourceHome }: StorePaths & { sourceHome: string },
  { authHome, shareAuthLock = false }: { authHome?: string | undefined; shareAuthLock?: boolean } = {},
): Pick<CodexHomeIo, 'mkdtemp' | 'removeDir' | 'linkSessionStore'> {
  // Personal settings may link back to the login home, but run state must stay app-owned.
  const privateEntries = new Set([...rollouts, 'config.toml', 'auth.json', 'session_index.jsonl', 'session_index.jsonl.lock',
    'history.jsonl', 'history.jsonl.lock', 'thread-writer-locks']);
  if (shareAuthLock) privateEntries.add('auth.lock');
  return {
    mkdtemp: async ({ prefix }) => {
      await createPrivateStore({ store, runHomes, sqliteHome, sourceHome });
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
  const paths = { store, sqliteHome, runHomes: join(store, 'run-homes') };
  const pruneAliases = createRolloutAliasPruner(paths);
  const sourceHome = hostEnv[CODEX_HOME_ENV];
  const profile = profileConfig ? { sqliteHome, fileAuth: authHome !== undefined } : undefined;
  return {
    sqliteHome,
    wrapStage: ({ stage }) => async (input, optional = {}) => {
      const hostEnv = withSourceHome({ hostEnv: input.hostEnv, sourceHome });
      const io = sessionStoreIo({ ...paths, sourceHome: resolveSourceCodexHomeDir({ hostEnv }) }, { authHome, shareAuthLock: profileConfig });
      const result = await stage({ ...input, hostEnv, io: { ...input.io, ...io }, profile }, optional);
      if (result.kind !== 'staged') return result;
      const { path } = result.home;
      return { ...result, home: { path, cleanup: async () => {
        await retainRolloutLinks({ runHome: path });
        await pruneAliases();
      } } };
    },
  };
}

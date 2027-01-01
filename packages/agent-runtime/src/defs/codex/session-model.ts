/** @file The model of a Codex session, from the thread index the CLI keeps. Codex 0.177.3 writes the model
 * of each turn to `threads.model` in `state_<n>.sqlite`. */
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { RuntimeEnv } from '@jini-ai/core/contracts/agents';
import { absentWhen, orFallback } from '@jini-ai/core/errors/idioms';
import { readTextFile } from '../../bounded-file.js';
import { recordedModel } from '../../resumed-model.js';

const THREAD_ID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const MAX_INDEXES = 4;
const MAX_CONFIG_BYTES = 1024 * 1024;

/** The directory of the index, or nothing when the login's settings may have moved it. */
async function nativeIndexHome(env: RuntimeEnv): Promise<string | undefined> {
  const home = env.CODEX_HOME?.trim() || join(env.HOME || homedir(), '.codex');
  const config = await absentWhen({ work: () => readTextFile({ path: join(home, 'config.toml'), maxBytes: MAX_CONFIG_BYTES }), codes: ['ENOENT'], kinds: [] });
  // An index left in the old place would name an old model.
  if (config !== undefined && /\bsqlite_home\b/.test(config)) return undefined;
  return env.CODEX_SQLITE_HOME?.trim() || home;
}

/** Newest first: an upgraded CLI moves its threads to the next index. */
async function indexPaths(home: string): Promise<string[]> {
  return (await readdir(home)).flatMap(name => {
    const version = /^state_(\d{1,6})\.sqlite$/.exec(name)?.[1];
    return version === undefined ? [] : [{ name, version: Number(version) }];
  }).sort((a, b) => b.version - a.version).slice(0, MAX_INDEXES).map(({ name }) => join(home, name));
}

function readThread(path: string, threadId: string): { model: unknown } | undefined {
  const db = new DatabaseSync(path, { readOnly: true, timeout: 250 });
  try { return db.prepare('SELECT substr(model, 1, 201) AS model FROM threads WHERE id = ?').get(threadId) as { model: unknown } | undefined; }
  finally { db.close(); }
}

export function readCodexSessionModel({ sessionId, env }: { sessionId: string; env: RuntimeEnv },
  { sqliteHome, ...observer }: { sqliteHome?: string; observe?: (required: { error: unknown }) => void } = {}): Promise<string | undefined> {
  return orFallback({ step: 'read a Codex session model', fallback: undefined, work: async () => {
    const home = THREAD_ID.test(sessionId) ? sqliteHome ?? await nativeIndexHome(env) : undefined;
    for (const path of home === undefined ? [] : await indexPaths(home)) {
      if (!(await stat(path)).isFile()) continue;
      const thread = readThread(path, sessionId.toLowerCase());
      if (thread) return recordedModel({ value: thread.model });
    }
    return undefined;
  } }, observer);
}

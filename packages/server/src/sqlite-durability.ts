import type { ServerRoute } from '@jini-ai/core/contracts/server';
import type { SqliteDb } from '@jini-ai/core/contracts/storage';
import { orFallbackSync } from '@jini-ai/core/errors/idioms';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { createSqliteOwnerSettings } from '@jini-ai/core/settings/sqlite';
import type { SqliteDurabilitySettings } from '@jini-ai/daemon/chat-settings';

const durabilityLogger = createConsoleLogger({ prefix: '[sqlite-durability]' });

/** The `synchronous` level of every database connection one daemon data directory owns. */
export function createSqliteDurabilitySetting(
  { sqlite, connections }: { sqlite: Pick<SqliteDb, 'exec' | 'prepare'>; connections: readonly Pick<SqliteDb, 'pragma'>[] },
  { initial = 'full' }: { initial?: 'full' | 'normal' | undefined } = {},
): SqliteDurabilitySettings {
  const storage = createSqliteOwnerSettings({
    db: { exec: sql => sqlite.exec(sql), prepare: sql => sqlite.prepare<string[]>(sql) },
  }, { table: 'jini_daemon_settings' });
  const key = { ownerId: 'local', workspaceId: 'app', key: 'sqliteSynchronous' };
  const get = () => {
    const stored = storage.get(key);
    return { synchronous: stored === 'full' || stored === 'normal' ? stored : initial };
  };
  // PRAGMA synchronous is per connection, so each one has to be told.
  const apply = (synchronous: 'full' | 'normal') => {
    for (const connection of connections) connection.pragma(`synchronous = ${synchronous === 'normal' ? 'NORMAL' : 'FULL'}`);
  };
  apply(get().synchronous);
  return {
    get,
    // All or nothing: a refused pragma or write leaves every connection on the stored level.
    async set({ synchronous }) {
      const previous = get().synchronous;
      let stored = false;
      try {
        apply(synchronous);
        storage.set({ ...key, value: synchronous });
        stored = true;
      } finally {
        // The first failure is the one to report; the next open re-applies the stored level anyway.
        if (!stored) {
          // The connection that refused the change may refuse this too.
          orFallbackSync({ work: () => apply(previous), fallback: undefined, step: 'Restore the SQLite durability level' }, {
            observe: ({ error, step }) => durabilityLogger.warn({ message: step }, { error }),
          });
        }
      }
      return { synchronous };
    },
  };
}

/** Local daemon settings routes use the surrounding daemon's API authentication. */
export function sqliteDurabilityRoutes(settings: SqliteDurabilitySettings): readonly ServerRoute[] {
  const path = '/api/settings/sqlite-durability';
  return [
    { method: 'GET', path, handler: () => Response.json(settings.get()) },
    { method: 'PUT', path, handler: async ({ request }) => {
      const body: unknown = await request.json().catch(() => undefined);
      // Give both missing and invalid values the same actionable validation response.
      if (!body || typeof body !== 'object' || Object.keys(body).length !== 1 ||
          !('synchronous' in body) || (body.synchronous !== 'full' && body.synchronous !== 'normal')) {
        return Response.json({ error: { code: 'SQLITE_DURABILITY_INVALID_INPUT', message: 'Pass { synchronous: "full" | "normal" }.' } }, { status: 400 });
      }
      return Response.json(await settings.set({ synchronous: body.synchronous }));
    } },
  ];
}

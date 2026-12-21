import type { ServerRoute } from '@jini-ai/core/contracts/server';
import { createSqliteOwnerSettings } from '@jini-ai/core/settings/sqlite';
import type { AgentExecutor } from '@jini-ai/daemon';
import type { PersonalCliToolsSettings } from '@jini-ai/daemon/chat-settings';
import type { KernelSqliteAccess } from './kernel-base.js';

/** Each daemon data directory owns one app preference. */
export function createPersonalCliToolsSetting({ sqlite, initial, closeLiveChats }: {
  sqlite: KernelSqliteAccess | null;
  initial?: 'app' | 'inherit-user' | undefined;
  closeLiveChats: NonNullable<AgentExecutor['closeLiveChats']>;
}): PersonalCliToolsSettings {
  const connection = sqlite?.connection;
  const storage = connection ? createSqliteOwnerSettings({
    db: { exec: sql => connection.exec(sql), prepare: sql => connection.prepare<string[]>(sql) },
  }, { table: 'jini_daemon_settings' }) : undefined;
  const key = { ownerId: 'local', workspaceId: 'app', key: 'cliIsolation' };
  let memoryValue: boolean | undefined;
  const get = () => {
    const stored = storage?.get(key) ?? memoryValue;
    return { enabled: typeof stored === 'boolean' ? stored : initial !== 'app' };
  };
  return {
    get,
    async set({ enabled }) {
      // Identical writes preserve existing live sessions.
      if (enabled === get().enabled) return { enabled };
      storage?.set({ ...key, value: enabled });
      memoryValue = enabled;
      // An active turn may be making this tool call, so let it deliver the response first.
      await closeLiveChats({ afterTurn: true });
      return { enabled };
    },
  };
}

/** Local daemon settings routes use the surrounding daemon's API authentication. */
export function personalCliToolsRoutes(settings: PersonalCliToolsSettings): readonly ServerRoute[] {
  const path = '/api/settings/personal-cli-tools';
  return [
    { method: 'GET', path, handler: () => Response.json(settings.get()) },
    { method: 'PUT', path, handler: async ({ request }) => {
      const body: unknown = await request.json().catch(() => undefined);
      // Give both missing and invalid values the same actionable validation response.
      if (!body || typeof body !== 'object' || Object.keys(body).length !== 1 ||
          !('enabled' in body) || typeof body.enabled !== 'boolean') {
        return Response.json({ error: { code: 'PERSONAL_CLI_TOOLS_INVALID_INPUT', message: 'Pass { enabled: boolean }.' } }, { status: 400 });
      }
      return Response.json(await settings.set({ enabled: body.enabled }));
    } },
  ];
}

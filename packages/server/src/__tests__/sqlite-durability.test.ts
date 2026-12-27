import Database from 'better-sqlite3';
import type { SqliteDb } from '@jini-ai/core/contracts/storage';
import { expect, it } from 'vitest';
import { createSqliteDurabilitySetting, sqliteDurabilityRoutes } from '../sqlite-durability.js';

it('applies full by default, and a stored level to every connection on the next open', async () => {
  const store = new Database(':memory:') as unknown as SqliteDb;
  const levels: string[] = [];
  const connections = [{ pragma: (source: string) => levels.push(source) }, { pragma: (source: string) => levels.push(source) }];
  const settings = createSqliteDurabilitySetting({ sqlite: store, connections });
  expect(settings.get()).toEqual({ synchronous: 'full' });
  await settings.set({ synchronous: 'normal' });
  expect(createSqliteDurabilitySetting({ sqlite: store, connections }).get()).toEqual({ synchronous: 'normal' });
  expect(levels).toEqual([
    'synchronous = FULL', 'synchronous = FULL', 'synchronous = NORMAL', 'synchronous = NORMAL',
    'synchronous = NORMAL', 'synchronous = NORMAL',
  ]);
  store.close();
});

function routeFixture() {
  const store = new Database(':memory:') as unknown as SqliteDb;
  const levels = ['', ''];
  let refuses = false;
  const connections = levels.map((_level, index) => ({ pragma: (source: string) => {
    if (refuses && index === 1 && source.endsWith('NORMAL')) throw new Error('refused');
    levels[index] = source;
  } }));
  const routes = sqliteDurabilityRoutes(createSqliteDurabilitySetting({ sqlite: store, connections }));
  const call = async (method: 'GET' | 'PUT', body?: string) => {
    const route = routes.find(candidate => candidate.method === method)!;
    const request = new Request('http://localhost/api/settings/sqlite-durability', { method, ...(body === undefined ? {} : { body }) });
    const response = await route.handler({ request } as Parameters<typeof route.handler>[0]) as Response;
    return { status: response.status, body: await response.json() as unknown };
  };
  return { store, levels, call, refuse: () => { refuses = true; } };
}

it('reads and writes the level over its routes, refusing an unknown body', async () => {
  const { store, levels, call } = routeFixture();
  expect(await call('PUT', '{"synchronous":"normal"}')).toEqual({ status: 200, body: { synchronous: 'normal' } });
  expect(await call('GET')).toEqual({ status: 200, body: { synchronous: 'normal' } });
  for (const body of ['', '{}', '{"synchronous":"off"}', '{"synchronous":"full","app":"x"}']) {
    expect((await call('PUT', body)).status).toBe(400);
  }
  expect(levels).toEqual(['synchronous = NORMAL', 'synchronous = NORMAL']);
  store.close();
});

it.each([
  ['a connection refuses the pragma', (f: ReturnType<typeof routeFixture>) => f.refuse()],
  ['the write fails', (f: ReturnType<typeof routeFixture>) => f.store.exec('DROP TABLE jini_daemon_settings')],
])('changes nothing when %s', async (_case, breakIt) => {
  const fixture = routeFixture();
  breakIt(fixture);
  await expect(fixture.call('PUT', '{"synchronous":"normal"}')).rejects.toThrow();
  expect(fixture.levels).toEqual(['synchronous = FULL', 'synchronous = FULL']);
  fixture.store.close();
});

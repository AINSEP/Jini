import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { createSqliteMediaTaskStore } from '../sqlite-task-store.js';
import { resolveProviderCredentialsFromEnv } from '../dispatch/credentials.js';
import { canonicalMediaProviderId, findProvider, normalizeMediaProviderMap, VENDOR_API_BASE_URLS } from '../catalog.js';

// hwb #7: the injected opener deliberately ignores the path. A hardwired constructor fails or opens another handle.
it('the durable media task store uses the host opener and retains its storage contract', async () => {
  const opened: Database.Database[] = [];
  const paths: string[] = [];
  const open = (file: string) => { paths.push(file); const db = new Database(':memory:'); opened.push(db); return db; };
  const tasks = await createSqliteMediaTaskStore({ dbPath: '/host-owned/tasks', open });
  try {
    await tasks.create({ id: 'task', ownerRef: 'run' });
    expect((await tasks.get('task'))?.status).toBe('queued');
    expect(paths).toEqual(['/host-owned/tasks']);
    expect(opened[0]!.prepare('SELECT id FROM jini_media_tasks').get()).toEqual({ id: 'task' });
  } finally { await tasks.close(); }
  expect(opened.map(db => db.open)).toEqual([false]);
});

// hwb #13: old IDs resolve to the dispatch owner, and canonical credentials win regardless of insertion order.
it('resolves old vendor ids and normalizes conflicting aliases without mutation', () => {
  for (const [alias, canonical] of [['nano-banana', 'nanobanana'], ['fal-ai', 'fal'], ['tavily-search', 'tavily']]) {
    expect(canonicalMediaProviderId({ id: alias! })).toBe(canonical);
    expect(findProvider({ id: alias! })).toBe(findProvider({ id: canonical! }));
  }
  const providers = { nanobanana: { model: 'canonical' }, 'nano-banana': { model: 'legacy' }, extension: { model: 'custom' } };
  expect(normalizeMediaProviderMap({ providers })).toEqual({ nanobanana: { model: 'canonical' }, extension: { model: 'custom' } });
  expect(providers['nano-banana']).toEqual({ model: 'legacy' });
  expect(findProvider({ id: 'openai' })?.defaultBaseUrl).toBe(VENDOR_API_BASE_URLS.openai);
  expect(canonicalMediaProviderId({ id: 'toString' })).toBe('toString');
});

it('legacy provider ids use the canonical credential environment precedence', () => {
  expect(resolveProviderCredentialsFromEnv({ providerId: 'tavily-search', env: { TAVILY_API_KEY: ' fixture-key ' } }, {})).toEqual({ apiKey: 'fixture-key' });
});

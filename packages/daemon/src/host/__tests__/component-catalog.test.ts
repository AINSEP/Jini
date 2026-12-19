import { expect, it, vi } from 'vitest';
import { buildMcpJsonServerEntry } from '../../agent-executor/mcp-bridge.js';
import { componentFixture, hit, rendererManifest } from './component-catalog.fixture.js';

it('mounts authenticated component search and describe with the injected renderer manifest intact', async () => {
  const f = await componentFixture();
  try {
    const search = await f.get('/api/components/search?q=daily%20forecast&limit=3');
    expect([search.status, await search.json()]).toEqual([200, { hits: [hit] }]);
    expect(f.catalog.search).toHaveBeenCalledExactlyOnceWith({ query: 'daily forecast' }, { limit: 3 });
    const described = await f.get(`/api/components/${rendererManifest.id}`);
    expect([described.status, await described.json()]).toEqual([200, rendererManifest]);
    expect(f.catalog.describe).toHaveBeenCalledExactlyOnceWith({ id: rendererManifest.id });
    expect((await f.get('/api/components/missing')).status).toBe(404);
  } finally { await f.close(); }
});

it('rejects missing, forged and expired run credentials before consulting either component query', async () => {
  const f = await componentFixture();
  try {
    for (const path of ['/api/components/search?q=forecast', `/api/components/${rendererManifest.id}`]) {
      expect((await f.get(path, {})).status).toBe(401);
      expect((await f.get(path, { authorization: 'Bearer forged' })).status).toBe(401);
    }
    await f.terminal();
    expect((await f.get('/api/components/search?q=forecast')).status).toBe(401);
    expect((await f.get(`/api/components/${rendererManifest.id}`)).status).toBe(401);
    expect(f.catalog.search).not.toHaveBeenCalled();
    expect(f.catalog.describe).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it('preserves the same-origin gates on both component routes', async () => {
  const f = await componentFixture();
  try {
    f.originPolicy.set({ allow: false });
    expect((await f.get('/api/components/search?q=forecast')).status).toBe(403);
    expect((await f.get(`/api/components/${rendererManifest.id}`)).status).toBe(403);
    expect(f.catalog.search).not.toHaveBeenCalled();
    expect(f.catalog.describe).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it('reports catalog failures without substituting a default manifest or tool catalog', async () => {
  const f = await componentFixture();
  try {
    vi.mocked(f.catalog.search).mockImplementation(() => { throw new Error('private catalog failure'); });
    vi.mocked(f.catalog.describe).mockImplementation(() => { throw new Error('private schema failure'); });
    for (const path of ['/api/components/search?q=forecast', `/api/components/${rendererManifest.id}`]) {
      const response = await f.get(path);
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain('private');
    }
  } finally { await f.close(); }
});

it.each([false, true])('advertises component availability through the existing launch entry (catalog: %s)', async supplied => {
  const f = await componentFixture({ supplied });
  try {
    const injection = f.make.mock.calls[0]![1]!.mcpJsonInjection!;
    expect(injection.componentCatalog).toBe(supplied);
    const entry = buildMcpJsonServerEntry({ runId: 'run', options: injection });
    expect(entry.env.JINI_COMPONENT_CATALOG).toBe(supplied ? '1' : '0');
    if (!supplied) {
      expect((await f.get('/api/components/search?q=forecast')).status).toBe(404);
      expect((await f.get(`/api/components/${rendererManifest.id}`)).status).toBe(404);
      expect((await f.get('/api/tools/search?q=scope')).status).toBe(200);
      expect((await f.get('/api/tools/scope_probe')).status).toBe(200);
    }
  } finally { await f.close(); }
});

it.each([
  [{}, { JINI_RUN_MANAGEMENT: '1', JINI_AGENT_LIST: '1' }],
  [{ runManagement: false }, { JINI_RUN_MANAGEMENT: '0', JINI_AGENT_LIST: '1' }],
  [{ agentList: false }, { JINI_RUN_MANAGEMENT: '1', JINI_AGENT_LIST: '0' }],
] as const)('preserves default daemon run tools with independent launch opt-outs (%j)', async (launch, expected) => {
  const f = await componentFixture({ launch });
  try {
    const options = f.make.mock.calls[0]![1]!.mcpJsonInjection!;
    expect(buildMcpJsonServerEntry({ runId: 'run', options }).env).toMatchObject(expected);
  } finally { await f.close(); }
});

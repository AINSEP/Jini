import { expect, it } from 'vitest';
import { buildMcpJsonServerEntry } from '../../agent-executor/mcp-bridge.js';
import { componentFixture, hit, rendererManifest } from './component-catalog.fixture.js';

it('advertises run and agent tools by default without losing component discovery', async () => {
  const fixture = await componentFixture();
  try {
    const search = await fixture.get('/api/components/search?q=forecast');
    expect([search.status, await search.json()]).toEqual([200, { hits: [hit] }]);
    const described = await fixture.get(`/api/components/${rendererManifest.id}`);
    expect([described.status, await described.json()]).toEqual([200, rendererManifest]);

    const options = fixture.make.mock.calls[0]![1]!.mcpJsonInjection!;
    const entry = buildMcpJsonServerEntry({ runId: 'run', options });
    expect(entry.env).toMatchObject({ JINI_RUN_MANAGEMENT: '1', JINI_AGENT_LIST: '1', JINI_COMPONENT_CATALOG: '1' });
  } finally { await fixture.close(); }
});

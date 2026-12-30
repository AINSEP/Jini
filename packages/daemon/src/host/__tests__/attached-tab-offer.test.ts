/**
 * @file What one run is offered through the assistant host when its browser tab claims only some of
 * the registered page tools: the real frontend control, tab attach, bridge routes and discovery.
 */
import { createInMemoryServer } from '@jini-ai/core/contracts/server/testing';
import { expect, it } from 'vitest';
import { fakeDaemonRouteHost } from '../../http/__tests__/fakes/route-host.js';
import { readFrames } from '../../http/__tests__/fakes/sse-reader.js';
import { createFrontendControl } from '../../http/frontend-control.js';
import { boot, credential, finish, fixture, gate, stubExecutor } from './fixture.js';
import { loopbackGet } from './loopback-fetch.js';
import { nodeApp } from './node-app.js';

const owner = { workspaceId: 'w', principalId: 'owner', tabId: 't' };

it('offers only the page tools the attached tab serves, and keeps tools served elsewhere', async () => {
  const f = fixture();
  const frontend = createFrontendControl({
    capabilities: ['page.find_elements', 'page.screenshot', 'admin.capture_screenshot']
      .map(id => ({ id, description: `${id} screenshot`, inputSchema: { type: 'object' } })),
    resolveBindToken: () => undefined,
    session: { resolveOwner: async () => owner },
    setTimer: () => ({ cancel: () => {} }),
  });
  const tools = { ...f.required.tools, build: (args: Parameters<typeof f.required.tools.build>[0]) =>
    [...f.required.tools.build(args), ...frontend.toolRegistrations] };
  const held = gate();
  const make = stubExecutor(async ({ runId }, _, lifecycle) => { await held.promise; await finish(lifecycle, runId); });
  const host = await boot({ ...f.required, tools, app: nodeApp() }, { makeAgentExecutor: make });
  const tab = new AbortController();
  try {
    const { runId } = await host.startTurn({ agentId: 'agent-a', prompt: 'look' }, { conversationId: 'c' });
    const { server, fetch: serveTab } = createInMemoryServer();
    for (const route of frontend.routes({ host: fakeDaemonRouteHost() })) server.route(route);
    const stream = await serveTab(new Request('http://local/api/frontend-sessions/stream?capability=page.find_elements', { signal: tab.signal }));
    const [attached] = await readFrames({ response: stream }).next();
    const { bindToken } = JSON.parse(attached!.slice('data: '.length)) as { bindToken: string };
    frontend.bindRequest({ runId, bindToken, owner, signal: tab.signal });

    const headers = { authorization: `Bearer ${await credential(make)({ runId })}`, 'content-type': 'application/json' };
    const get = (path: string) => loopbackGet({ daemonUrl: host.daemonUrl, path }, { headers });
    const found = await (await get('/api/tools/search?q=screenshot&limit=20')).json() as { tools?: { id: string }[]; hits?: { id: string }[] };
    const offered = JSON.stringify(found);
    expect(offered).toContain('page.find_elements');
    expect(offered).not.toContain('page.screenshot');
    expect(offered).not.toContain('admin.capture_screenshot');
    for (const id of ['page.screenshot', 'admin.capture_screenshot']) {
      expect((await get(`/api/tools/${id}`)).status).toBe(404);
    }
    const batch = await (await get('/api/tools/page.batch')).text();
    expect(batch).toContain('page.find_elements');
    expect(batch).not.toContain('page.screenshot');
    expect((await get('/api/tools/scope_probe')).status).toBe(200);
  } finally {
    tab.abort();
    held.release();
    await host.close({});
  }
});

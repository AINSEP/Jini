import { createInMemoryServer, createRecordingOriginPolicy } from '@jini-ai/core/contracts/server/testing';
import { vi } from 'vitest';
import type { ComponentCatalogEntry, ComponentCatalogQuery } from '../../http/component-catalog.js';
import { fakeDaemonRouteHost } from '../../http/__tests__/fakes/route-host.js';
import { boot, credential, finish, fixture, stubExecutor } from './fixture.js';

// The host supplies its renderer's wire manifest, including nested schema constraints.
export const rendererManifest: ComponentCatalogEntry = {
  id: 'forecast.view', provider: 'host', capabilities: ['forecast', 'editable'],
  description: 'Editable daily forecast',
  propsSchema: { type: 'object', required: ['days'], additionalProperties: false,
    properties: { days: { type: 'array', minItems: 1, items: { type: 'object', required: ['temperature'],
      properties: { temperature: { type: 'number' }, unit: { enum: ['C', 'F'] } } } } } },
};
const { propsSchema: _schema, ...metadata } = rendererManifest;
export const hit = { ...metadata, score: 7 };

export async function componentFixture({ supplied = true, launch }: {
  supplied?: boolean;
  launch?: { runManagement?: boolean; agentList?: boolean };
} = {}) {
  const f = fixture();
  f.required.mcp.launch = { ...f.required.mcp.launch, ...launch };
  const server = createInMemoryServer();
  const originPolicy = createRecordingOriginPolicy();
  const routeHost = fakeDaemonRouteHost({}, { originPolicy });
  const catalog: ComponentCatalogQuery = {
    search: vi.fn(() => [hit]),
    describe: vi.fn(({ id }) => id === rendererManifest.id ? rendererManifest : null),
  };
  const make = stubExecutor();
  f.required.app = { prepare: () => ({ routeHost, listen: f.app.listen,
    mount: ({ routes }) => routes.forEach(route => server.server.route(route)),
  }) };
  const host = await boot({ ...f.required, ...(supplied ? { componentCatalog: catalog } : {}) }, { makeAgentExecutor: make });
  const { runId } = await host.startTurn({ agentId: 'agent-a', prompt: 'forecast' });
  const headers = { authorization: `Bearer ${await credential(make)({ runId })}` };
  const get = (path: string, auth: NonNullable<RequestInit['headers']> = headers) => server.fetch(new Request(`http://host${path}`, { headers: auth }));
  const terminal = () => finish(make.mock.calls[0]![0].lifecycle, runId);
  const close = async () => { await terminal(); await host.close({}); };
  return { host, catalog, make, get, terminal, close, originPolicy };
}

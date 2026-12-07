import { createInMemoryServer } from '@jini-ai/core/contracts/server/testing';
import { expect, it } from 'vitest';
import { createCanvasCatalog, validateCanvas } from '../../packages/canvas/src/views/core/index.js';
import { componentCatalogRoutes } from '../../packages/daemon/src/http/component-catalog.js';
import { fakeDaemonRouteHost } from '../../packages/daemon/src/http/__tests__/fakes/route-host.js';
import { buildToolIndex, handleToolCall } from '../../packages/mcp/src/server/tool-protocol.js';
import { COMPONENT_CATALOG_TOOLS } from '../../packages/mcp/src/server/tools/component-catalog-tools.js';
import { buildA2uiCatalogFromRegistry } from '../../packages/ui/src/features/a2ui/catalog-from-registry.js';
import { nativeDataTableManifest } from '../../packages/ui/src/features/interactive-ui/providers/native/data-table.manifest.js';

it('serves the Canvas runtime manifest and its exact derived schema through HTTP and MCP', async () => {
  const id = nativeDataTableManifest.id;
  const { catalog, query } = createCanvasCatalog({
    catalogId: 'pages', manifests: [nativeDataTableManifest], buildCatalog: buildA2uiCatalogFromRegistry,
  });
  const { server, fetch } = createInMemoryServer();
  for (const route of componentCatalogRoutes({ deps: { catalog: query }, host: fakeDaemonRouteHost() })) server.route(route);
  const baseUrl = 'http://local';
  const request = (path: string): Promise<Response> => fetch(new Request(baseUrl + path));
  const tools = buildToolIndex({ tools: COMPONENT_CATALOG_TOOLS });
  const call = (name: string, rawArgs: Record<string, unknown>) =>
    handleToolCall({ name, tools, ctx: { baseUrl, fetchImpl: (url, init) => fetch(new Request(url, init)) } }, { rawArgs });

  const response = await request(`/api/components/${id}`);
  expect(response.status).toBe(200);
  const descriptor = await response.json();
  expect(descriptor).toEqual(query.describe({ id }));
  expect(descriptor.propsSchema.required).toContain('rows');
  expect((await call('describe_component', { id })).content).toEqual([{ type: 'text', text: JSON.stringify(descriptor) }]);

  const find = await request('/api/components/search?q=table&limit=1');
  const { hits } = await find.json();
  expect(hits[0]).toMatchObject({ id });
  expect(hits[0]).not.toHaveProperty('propsSchema');
  expect((await call('search_components', { query: 'table', limit: 1 })).content).toEqual([{ type: 'text', text: JSON.stringify(hits) }]);

  const root = { id: 'root', component: id };
  const value = { version: 1, catalogId: 'pages', title: 'Table', nodes: [{ ...root, props: { columns: [{ key: 'name', label: 'Name' }], rows: [] } }] };
  expect(validateCanvas({ catalog, value })).toMatchObject({ ok: true });
  expect(validateCanvas({ catalog, value: { ...value, nodes: [{ ...root, props: {} }] } }))
    .toMatchObject({ ok: false, issue: { code: 'invalid-props' } });
});

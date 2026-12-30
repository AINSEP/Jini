import { createToolRegistry, type ToolDescriptor } from '@jini-ai/core';
import { expect, it } from 'vitest';
import { createRunToolViews } from '../run-tools.js';

const principal = { id: 'owner' };
const descriptor = (id: string): ToolDescriptor => ({ id, description: id, inputSchema: { type: 'object' } });

it('updates frontend discovery when the bound surface changes its available actions', async () => {
  const localRegistry = createToolRegistry({});
  const ids = ['page.screenshot', 'admin.capture_screenshot', 'page.context'];
  for (const id of ids) {
    localRegistry.register({ descriptor: descriptor(id), policy: { authorize: () => 'allow' }, handler: async () => ({}) });
  }
  let claims = new Set(['page.context']);
  const views = createRunToolViews({
    localRegistry,
    localExecutor: {
      execute: async () => { throw new Error('Discovery must not run a tool'); },
      resumeConfirmation: () => {},
      cancel: () => {},
      getAuditRecord: () => null,
    },
    catalogFor: () => ({
      search: () => ids.map(id => ({ id, description: id, source: 'run', score: 1 })),
      describe: ({ id }) => ({ id, description: id, source: 'run', inputSchema: { type: 'object' } }),
    }),
    liveFrontend: ({ toolId }) => claims.has(toolId),
  });
  try {
    await views.prepare({ runId: 'a', scope: null, principal });
    const { registry, catalog } = views.get({ runId: 'a' })!;
    expect(registry.list({}).map(tool => tool.id)).toEqual(['page.context']);
    expect(catalog!.search({ query: 'screenshot' }).map(hit => hit.id)).toEqual(['page.context']);
    for (const id of ids.slice(0, 2)) {
      expect(catalog!.describe({ id })).toBeNull();
      expect(catalog!.describeForStartup!({ id })?.inputSchema).toBeUndefined();
    }
    claims = new Set(['page.screenshot']);
    expect(registry.list({}).map(tool => tool.id)).toEqual(['page.screenshot']);
    expect(catalog!.describe({ id: 'page.context' })).toBeNull();
    expect(catalog!.describe({ id: 'page.screenshot' })?.metadata).toMatchObject({ mcpGatewayOnly: true });
  } finally { await views.close({}); }
});

it('publishes the live argument contract in the run registry and catalog, leaving others as registered', async () => {
  const localRegistry = createToolRegistry({});
  for (const id of ['page.batch', 'page.context']) {
    localRegistry.register({ descriptor: { ...descriptor(id), inputExample: {} }, policy: { authorize: () => 'allow' }, handler: async () => ({}) });
  }
  const narrowed = { type: 'object' as const, properties: { only: { type: 'string' as const } } };
  const views = createRunToolViews({
    localRegistry,
    localExecutor: {
      execute: async () => { throw new Error('Discovery must not run a tool'); },
      resumeConfirmation: () => {}, cancel: () => {}, getAuditRecord: () => null,
    },
    catalogFor: () => ({ search: () => [], describe: ({ id }) => ({ id, description: id, source: 'run', inputSchema: { type: 'object' } }) }),
    liveFrontend: () => true,
    liveContract: ({ toolId }) => toolId === 'page.batch' ? { inputSchema: narrowed } : undefined,
  });
  try {
    await views.prepare({ runId: 'a', scope: null, principal });
    const { registry, catalog } = views.get({ runId: 'a' })!;
    const listed = registry.list({});
    expect(listed.map(({ id, inputSchema, inputExample }) => ({ id, inputSchema, inputExample }))).toEqual([
      { id: 'page.batch', inputSchema: narrowed, inputExample: undefined },
      { id: 'page.context', inputSchema: { type: 'object' }, inputExample: {} },
    ]);
    expect(catalog!.describe({ id: 'page.batch' })?.inputSchema).toEqual(narrowed);
    expect(catalog!.search({ query: 'page.batch' })[0]?.inputSignature).toContain('only');
  } finally { await views.close({}); }
});

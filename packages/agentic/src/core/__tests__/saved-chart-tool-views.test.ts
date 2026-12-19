import { expect, test } from 'vitest';
import { createSavedCharts, createSavedChartToolRegistrations, savedChartViewCoverage, type SavedChart } from '../saved-charts.js';

test('combines saved chart reads and displays without changing the old calls', async () => {
  const chart: SavedChart = {
    id: 'example-chart', title: 'Example', snapshot: { kind: 'table', columns: [{ key: 'total', label: 'Total' }], rows: [{ total: 2 }] },
    createdAt: '2026-12-19', updatedAt: '2026-12-19', revision: '2', pinned: false, trashed: false,
  };
  const charts = createSavedCharts({
    store: {
      insert: async () => { throw new Error('Unexpected save'); },
      get: async ({ id, scope }) => id === chart.id && scope === 'viewer' ? chart : null,
      list: async () => { throw new Error('Unexpected list'); },
      change: async () => { throw new Error('Unexpected change'); },
    },
    parseChart: () => { throw new Error('Unexpected chart parsing'); },
    mintId: () => 'new-id',
    now: () => '2026-12-19',
  });
  const tools = createSavedChartToolRegistrations({ charts, policy: { authorize: () => 'allow' as const } });
  const combined = tools.find(({ descriptor }) => descriptor.id === 'chart.inspect')!;
  const schema = combined.descriptor.inputSchema as { properties: { view: { enum: string[] } } };
  const ctx = { input: { id: chart.id }, executionId: 'run-1', principal: { id: 'viewer' }, run: { id: 'run-1' }, signal: new AbortController().signal };
  expect(combined.descriptor.metadata?.search?.aliases).toEqual(Object.keys(savedChartViewCoverage));
  for (const [id, { tool, args }] of Object.entries(savedChartViewCoverage)) {
    const legacy = tools.find(({ descriptor }) => descriptor.id === id)!;
    expect(tool).toBe(combined.descriptor.id);
    expect(schema.properties.view.enum).toContain(args.view);
    expect(await combined.handler({ ...ctx, input: { ...ctx.input, ...args } })).toEqual(await legacy.handler(ctx));
  }
  expect(() => combined.handler(ctx)).toThrow('Choose record or display');
});

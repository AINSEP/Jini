import { expect, it, vi } from 'vitest';
import { createSavedCharts, type ChartStore, type SavedChart } from '@jini-ai/agentic/core';
import { chartSpecSchema } from '../../../features/charts/contract.js';

it('round-trips the UI chart schema through the saved-chart service', async () => {
  let saved: SavedChart | null = null;
  const insert = vi.fn<ChartStore['insert']>(async ({ chart }) => (saved = { ...chart, revision: '1' }));
  const charts = createSavedCharts({
    store: { insert, get: async () => saved, list: async () => ({ items: [], nextCursor: null }), change: async () => null },
    parseChart: raw => chartSpecSchema.parse(raw), mintId: () => '1', now: () => '2026-12-08',
  });
  const spec = { kind: 'bar', data: [{ name: 'A', n: 3 }], categoryKey: 'name', series: [{ key: 'n' }] };
  const entry = { scope: 'library', title: 'Numbers' };
  const chart = await charts.save({ ...entry, snapshot: { kind: 'chart', spec } });
  expect(await charts.open({ scope: entry.scope, id: chart.id })).toEqual({
    id: '1', title: 'Numbers', component: 'chart.spec', props: { spec },
  });
  expect(() => charts.save({ ...entry, snapshot: { kind: 'chart', spec: { ...spec, data: null } } }))
    .toThrow('Invalid chart specification.');
  expect(insert).toHaveBeenCalledTimes(1);
});

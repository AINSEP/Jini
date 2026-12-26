import { expect, it, vi } from 'vitest';
import {
  createMappedChartStore, createSavedCharts, createSavedChartToolRegistrations, type ChartRecordStore,
  type SavedChart, type VisualizationSnapshot,
} from '../src/core/index.js';

it('edits and undoes native chart metadata under the original ID without rewriting the spec or links', async () => {
  const spec = {
    kind: 'bar', data: [{ day: 'Monday', n: 12 }], categoryKey: 'day', series: [{ key: 'n' }],
    legacyFormat: { decimals: 2, units: 'items' },
  };
  const snapshot: VisualizationSnapshot = { kind: 'chart', spec };
  const original = {
    key: ' legacy chart ', generation: 7, caption: 'Weekly totals', summary: 'Old description',
    snapshot, favorite: true, trashed: false, changed: '2026-12-01',
    pinnedViews: ['summary-view'], cardLinks: ['totals-card'],
  };
  type Row = Omit<typeof original, 'summary'> & { summary: string | null };
  let current: Row = original;
  let previous: Row | null | undefined;
  const failInsert = vi.fn((): never => { throw new Error('Expected an in-place edit.'); });
  const records: ChartRecordStore<Row, never, Partial<Row>> = {
    insert: failInsert,
    async get({ scope, id }) { return scope === 'owner' && id === current.key ? current : null; },
    async list({ scope }) { return { items: scope === 'owner' ? [current] : [], nextCursor: null }; },
    async write({ scope, id, expectedRevision, now }, edit) {
      if (scope !== 'owner' || id !== current.key || expectedRevision !== String(current.generation)) return null;
      const write = edit({ current, ...(previous === undefined ? {} : { previous }) });
      if (!write || write.kind === 'duplicate') return null;
      const next = write.kind === 'patch' ? { ...current, ...write.patch } : write.previous;
      previous = current;
      current = { ...next, generation: current.generation + 1, changed: now };
      return current;
    },
  };
  const store = createMappedChartStore({
    records,
    mapping: {
      read: row => ({
        id: row.key, revision: String(row.generation), title: row.caption,
        ...(row.summary === null ? {} : { description: row.summary }),
        snapshot: row.snapshot, createdAt: original.changed, updatedAt: row.changed, pinned: row.favorite, trashed: row.trashed,
      }),
      create: failInsert,
      patch: (_row, changes) => ({
        ...(changes.title === undefined ? {} : { caption: changes.title }),
        ...(changes.description === undefined ? {} : { summary: changes.description }),
      }),
    },
  });
  const parseChart = vi.fn((): never => { throw new Error('A legacy record should already be displayable.'); });
  const charts = createSavedCharts({ store, parseChart, mintId: () => 'unused', now: () => '2026-12-26' });
  const tools = createSavedChartToolRegistrations({ charts, policy: { authorize: () => 'allow' } });
  const run = (id: string, input: unknown) => tools.find(tool => tool.descriptor.id === id)!.handler({
    principal: { id: 'owner' }, run: { id: 'run' }, executionId: 'call', signal: new AbortController().signal, input,
  });
  const id = original.key;
  const edit = { kind: 'metadata', patch: { title: ' Updated totals ', description: null } };
  const result = await run('chart.change', { id, expectedRevision: '7', change: edit }) as SavedChart;
  expect(result).toMatchObject({ id, revision: '8', title: 'Updated totals', pinned: true, snapshot });
  expect(result).not.toHaveProperty('description');
  expect(current).toEqual({ ...original, caption: 'Updated totals', summary: null, generation: 8, changed: '2026-12-26' });
  expect(current.snapshot).toBe(original.snapshot);
  expect(current.cardLinks).toBe(original.cardLinks);
  expect(current.pinnedViews).toBe(original.pinnedViews);
  await expect(run('chart.inspect', { id, view: 'display' })).resolves.toEqual({
    id, title: 'Updated totals', component: 'chart.spec', props: { spec },
  });

  await expect(run('chart.change', { id, expectedRevision: '7', change: { kind: 'undo' } })).resolves.toBeNull();
  await expect(run('chart.change', { id, expectedRevision: '8', change: { kind: 'undo' } })).resolves.toMatchObject({
    id, revision: '9', title: original.caption, description: original.summary, snapshot,
  });
  expect(current).toEqual({ ...original, generation: 9, changed: '2026-12-26' });
  expect(parseChart).not.toHaveBeenCalled();
  expect(failInsert).not.toHaveBeenCalled();
});

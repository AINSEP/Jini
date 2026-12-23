import { expect, it, vi } from 'vitest';
import { fromJSONSchema, z } from 'zod';
import type { ChartSpec } from '@jini-ai/core/contracts/charts';
import { matchesSavedChartWords, createSavedCharts, createSavedChartToolRegistrations, type ChartStore, type SavedChart } from '../src/core/saved-charts.js';

// Keep the fixture parser transparent so the snapshot test measures the service's detachment.
const fixtureChart = z.custom<ChartSpec>(raw => raw !== null && typeof raw === 'object' && 'kind' in raw && raw.kind === 'bar');

function fixture() {
  const rows = new Map<string, SavedChart>();
  let next = 1;
  const store: ChartStore = {
    async insert({ scope, chart }) {
      const saved = { ...chart, revision: '1' };
      rows.set(scope + '/' + chart.id, saved);
      return saved;
    },
    async get({ scope, id }) { return rows.get(scope + '/' + id) ?? null; },
    async list({ scope, folderId }) { return { items: [...rows].filter(([key, chart]) =>
      key.startsWith(scope + '/') && !chart.trashed && (folderId === undefined || folderId === chart.folderId)).map(([, row]) => row), nextCursor: null }; },
    async search(input) {
      const page = await store.list(input);
      return { ...page, items: page.items.filter(chart => matchesSavedChartWords(chart, input.words)) };
    },
    async replace({ scope, id, expectedRevision, snapshot, now }) {
      const key = scope + '/' + id;
      const row = rows.get(key);
      if (!row || row.revision !== expectedRevision) return null;
      const updated = { ...row, snapshot, updatedAt: now, revision: '2' };
      rows.set(key, updated);
      return updated;
    },
    async change({ scope, id, expectedRevision, change, now, duplicateId }) {
      const key = scope + '/' + id;
      const row = rows.get(key);
      if (!row || row.revision !== expectedRevision) return null;
      const update: SavedChart = { ...row, updatedAt: now, revision: '2',
        ...(change.kind === 'rename' ? { title: change.title } : {}),
        ...(change.kind === 'pin' ? { pinned: change.pinned } : {}),
        ...(change.kind === 'trash' ? { trashed: true } : {}),
        ...(change.kind === 'restore' ? { trashed: false } : {}),
        ...(change.kind === 'duplicate' && duplicateId ? { id: duplicateId, title: change.title ?? row.title } : {}),
      };
      rows.set(scope + '/' + update.id, update);
      return update;
    },
  };
  return createSavedCharts({ store, parseChart: raw => fixtureChart.parse(raw), mintId: () => String(next++), now: () => '2026-12-08' });
}

it('saves an exact detached snapshot and disallows cross-scope reads and stale writes', async () => {
  const charts = fixture();
  const scope = 'library';
  const spec = { kind: 'bar', data: [{ name: 'A', n: 3 }], categoryKey: 'name', series: [{ key: 'n' }] };
  const saved = await charts.save({ scope, title: 'Numbers', folderId: 'opaque', snapshot: { kind: 'chart', spec } });
  spec.data[0]!.n = 4;
  expect((await charts.get({ scope, id: saved.id }))?.snapshot).toEqual({ kind: 'chart', spec: { ...spec, data: [{ name: 'A', n: 3 }] } });
  expect(await charts.get({ scope: 'unrelated', id: saved.id })).toBeNull();
  expect(await charts.change({ scope, id: saved.id, expectedRevision: 'stale', change: { kind: 'rename', title: 'Other' } })).toBeNull();
  expect((await charts.list({ scope, folderId: 'opaque' })).items.map(row => row.id)).toEqual([saved.id]);
});

it('saves table data but not surface actions, duplicates independently, and uses host Trash and restore', async () => {
  const charts = fixture();
  const scope = 'library';
  const saved = await charts.save({ scope, title: 'Table', snapshot: { kind: 'table', columns: [{ key: 'n', label: 'Count' }],
    rows: [{ n: 2 }], action: { event: 'unexpected' } } });
  expect(saved.snapshot).toEqual({ kind: 'table', columns: [{ key: 'n', label: 'Count' }], rows: [{ n: 2 }] });
  const copy = await charts.change({ scope, id: saved.id, expectedRevision: saved.revision, change: { kind: 'duplicate', title: 'Copy' } });
  expect(copy?.id).not.toBe(saved.id);
  expect((await charts.get({ scope, id: saved.id }))?.title).toBe('Table');
  const trashed = await charts.change({ scope, id: saved.id, expectedRevision: saved.revision, change: { kind: 'trash' } });
  expect((await charts.list({ scope })).items.map(row => row.title)).toEqual(['Copy']);
  const restored = await charts.change({ scope, id: saved.id, expectedRevision: trashed!.revision, change: { kind: 'restore' } });
  expect(restored?.trashed).toBe(false);
  expect((await charts.list({ scope })).items.map(row => row.title)).toEqual(['Table', 'Copy']);
});

it('registers paired chart writes and reads with host authorization', () => {
  const policy = { authorize: vi.fn(() => 'deny' as const) };
  const registrations = createSavedChartToolRegistrations({ charts: fixture(), policy });
  expect(registrations.map(({ descriptor }) => [descriptor.id, descriptor.readOnly])).toEqual([
    ['chart.list', true], ['chart.get', true], ['chart.open', true], ['chart.inspect', true], ['chart.save', false], ['chart.change', false],
  ]);
  expect(registrations.every(tool => tool.policy === policy)).toBe(true);
});

it('publishes an example validated by each saved-chart tool schema', () => {
  const registrations = createSavedChartToolRegistrations({ charts: fixture(), policy: { authorize: () => 'allow' } });
  for (const { descriptor } of registrations) {
    expect(descriptor, descriptor.id).toHaveProperty('inputExample');
    expect(fromJSONSchema(descriptor.inputSchema as Record<string, unknown>).safeParse(descriptor.inputExample).success, descriptor.id).toBe(true);
  }
});

it('registers legacy chart services without advertising unsupported actions', () => {
  const { features: _features, replace: _replace, ...charts } = fixture();
  const tools = createSavedChartToolRegistrations({ charts, policy: { authorize: () => 'allow' } });
  const list = tools.find(({ descriptor }) => descriptor.id === 'chart.list')!;
  const change = tools.find(({ descriptor }) => descriptor.id === 'chart.change')!;
  expect(list.descriptor.inputSchema).toMatchObject({ properties: expect.not.objectContaining({ query: expect.anything() }) });
  expect(change.descriptor.inputSchema).toMatchObject({
    properties: { change: { properties: { kind: { enum: ['rename', 'duplicate', 'pin', 'trash', 'restore'] } } } },
  });
  expect(() => change.handler({
    principal: { id: 'owner' }, run: { id: 'run' }, executionId: 'call', signal: new AbortController().signal,
    input: { id: 'chart', expectedRevision: '1', change: { kind: 'replace' } },
  })).toThrow('This chart store does not support replacing data.');
});

it('cannot open a chart in a model-supplied foreign scope', async () => {
  const charts = fixture();
  const chart = await charts.save({ scope: 'foreign', title: 'Private', snapshot: {
    kind: 'table', columns: [{ key: 'n', label: 'Count' }], rows: [{ n: 2 }],
  } });
  const tools = createSavedChartToolRegistrations({ charts, policy: { authorize: () => 'allow' } });
  await expect(tools.find(({ descriptor }) => descriptor.id === 'chart.open')!.handler({
    principal: { id: 'owner' }, run: { id: 'run' }, executionId: 'call', signal: new AbortController().signal,
    input: { scope: 'foreign', id: chart.id },
  })).resolves.toBeNull();
});

it('names the chart id field and its permitted length', () => {
  const get = createSavedChartToolRegistrations({ charts: fixture(), policy: { authorize: () => 'allow' } })
    .find(({ descriptor }) => descriptor.id === 'chart.get')!;
  expect(() => get.handler({
    principal: { id: 'owner' }, run: { id: 'run' }, executionId: 'call', signal: new AbortController().signal,
    input: { id: '' },
  })).toThrow('id must be text from 1 to 256 characters.');
});

it('opens the stored data via existing component IDs and does not render a trashed chart', async () => {
  const charts = fixture();
  const scope = 'library';
  const saved = await charts.save({ scope, title: 'Table', snapshot: { kind: 'table', columns: [{ key: 'n', label: 'Count' }], rows: [{ n: 2 }] } });
  expect(await charts.open({ scope, id: saved.id })).toEqual({ id: saved.id, title: 'Table', component: 'native.data-table', props: {
    columns: [{ key: 'n', label: 'Count' }], rows: [{ n: 2 }],
  } });
  await charts.change({ scope, id: saved.id, expectedRevision: saved.revision, change: { kind: 'trash' } });
  expect(await charts.open({ scope, id: saved.id })).toBeNull();
});

it('finds words across saved chart metadata and replaces data under the existing revision', async () => {
  const charts = fixture();
  const scope = 'library';
  const tools = createSavedChartToolRegistrations({ charts, policy: { authorize: () => 'allow' } });
  const run = (id: string, input: unknown) => tools.find(({ descriptor }) => descriptor.id === id)!.handler({
    principal: { id: scope }, run: { id: 'run' }, executionId: 'call', signal: new AbortController().signal, input,
  });
  const spec: ChartSpec = { kind: 'bar', categoryKey: 'day', series: [{ key: 'n' }], data: [{ day: 'Mo', n: 2 }] };
  const snapshot = { kind: 'chart', spec };
  const chart = await run('chart.save', { title: 'Orders', name: 'January', description: 'Online', notes: 'Audited', snapshot }) as SavedChart;

  expect(await run('chart.list', { query: 'audited january ORDERS online' })).toMatchObject({ items: [{ id: chart.id }] });
  expect(await run('chart.list', { query: 'orders pending' })).toMatchObject({ items: [] });

  const replacement = { ...snapshot, spec: { ...spec, data: [{ day: 'Mo', n: 3 }] } };
  const key = { id: chart.id, expectedRevision: chart.revision };
  expect(await run('chart.change', { ...key, change: { kind: 'replace', snapshot: replacement } })).toMatchObject({
    id: chart.id, revision: '2', snapshot: replacement,
  });
  expect(await run('chart.change', { ...key, change: { kind: 'replace', snapshot } })).toBeNull();
});

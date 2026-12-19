import { expect, it, vi } from 'vitest';
import { assertSharedRender, runProviderEntryConformance } from '@jini-ai/core/provider-entry/testkit';
import { chartMethods, type ChartModel, type ChartProvider, type ChartProviderEntry } from '@jini-ai/core/contracts/charts';
import { applyChartTheme, mountChart } from '../browser.js';
import { createChartProviderRegistry } from '../registry.js';
import { renderChartTable } from '../table.js';
import { chartSpecSchema, toChartModel } from '../contract.js';

const spec: ChartModel = {
  schemaVersion: 1, kind: 'bar', data: [{ day: 'Mon', count: 3 }],
  categoryKey: 'day', series: [{ key: 'count' }], native: { example: { privateColor: 'blue' } },
};
const theme = { mode: 'light' } as const;

function table(): ChartProviderEntry<HTMLElement> {
  return {
    id: 'plugin.example', enabled: true, kinds: ['bar'],
    load: async () => ({
      mount({ element, spec: model }, { onError }) {
        renderChartTable({ element, spec: model });
        return {
          update({ spec: next }) {
            if (next.kind !== 'bar') return onError(new Error('Unsupported kind'));
            renderChartTable({ element, spec: next });
          },
          destroy() { element.replaceChildren(); },
        };
      },
    }),
  };
}

function register(source = table()) {
  return createChartProviderRegistry({ providers: [source] }).list()[0]!;
}

runProviderEntryConformance(it, { makeEntry: () => register().definition, sampleRequest: () => ({ spec }) });

it('mounts shared fields synchronously, updates, reports an error and releases the resource', async () => {
  const entry = register();
  expect(entry.id).toBe('plugin.example');
  expect(entry.definition.id).toBe('plugin_example');
  expect(entry.port).toEqual({ kind: 'resource', methods: chartMethods });
  expect(entry.credentialKeys).toEqual([]);
  expect(entry.supports?.({ spec: { ...spec, kind: 'line' } })).toBe(false);
  const port = await entry.load({});
  await assertSharedRender(spec, shared => {
    const element = document.createElement('div');
    const onError = vi.fn();
    const handle = port.mount({ element, spec: shared, theme, applyTheme: applyChartTheme }, { onError });
    expect(element.querySelector('tbody')?.textContent).toBe('Mon3');
    handle.update({ spec: { ...shared, data: [{ day: 'Tue', count: 7 }] }, theme });
    expect(element.querySelector('tbody')?.textContent).toBe('Tue7');
    handle.update({ spec: { ...shared, kind: 'line' }, theme });
    expect(onError).toHaveBeenCalledExactlyOnceWith(new Error('Unsupported kind'));
    handle.destroy();
    expect(element.childElementCount).toBe(0);
    return !('native' in shared);
  });
});

it('does not load duplicate or colliding wire names and refuses a missing mount at first load', async () => {
  const load = vi.fn(async () => ({} as ChartProvider<HTMLElement>));
  const source = { ...table(), load };
  for (const id of ['plugin.example', 'plugin_example']) {
    expect(() => createChartProviderRegistry({ providers: [source, { ...source, id }] })).toThrow(/already registered/);
  }
  const entry = register(source);
  expect(load).not.toHaveBeenCalled();
  await expect(entry.load({})).rejects.toThrow('Missing provider method mount');
  expect(load).toHaveBeenCalledTimes(1);
});

it('shares an in-flight provider load while only mounting the latest revision', async () => {
  const mount = vi.fn<ChartProvider<HTMLElement>['mount']>(() => ({ update() {}, destroy() {} }));
  const load = vi.fn(async () => ({ mount }));
  const registry = createChartProviderRegistry({ providers: [{ ...table(), load }] });
  const element = document.createElement('div');
  const legacy = { kind: 'bar', data: spec.data, series: spec.series };
  const chart = mountChart({ element, registry, spec });
  await Promise.all([chart.ready, chart.update({ spec: legacy })]);
  expect(load).toHaveBeenCalledTimes(1);
  expect(mount).toHaveBeenCalledTimes(1);
  expect(mount.mock.calls[0]![0].spec).toEqual({ ...legacy, schemaVersion: 1 });
  chart.destroy();
  expect(element.childElementCount).toBe(0);
});

it('preserves versioned models and rejects unsupported schema versions', () => {
  expect(toChartModel(spec)).toBe(spec);
  expect(chartSpecSchema.parse(spec)).toEqual(spec);
  const future = { ...spec, schemaVersion: 2 };
  expect(chartSpecSchema.safeParse(future).success).toBe(false);
  expect(() => toChartModel(future)).toThrow('Unsupported chart schema version');
});

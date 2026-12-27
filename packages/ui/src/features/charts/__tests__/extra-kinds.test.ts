import { describe, expect, it } from 'vitest';
import { chartKindProblem, formatChartColumn, type ChartSpec } from '@jini-ai/core/contracts/charts';
import { chartSpecSchema } from '../contract.js';
import { chartSpecPropsSchema } from '../wire.js';
import { chartCatalogManifests } from '../catalog-manifests.js';
import { createChartProviderRegistry, selectChartProviders } from '../registry.js';

const rows: ChartSpec['data'] = [{ m: 'Jan', a: 1, b: 2 }];
const spec = (kind: string): ChartSpec => ({ kind, categoryKey: 'm', series: [{ key: 'a' }, { key: 'b' }], data: rows });

describe('funnel, heatmap and combo in the shared spec', () => {
  it.each(['funnel', 'heatmap', 'combo'])('admits %s', (kind) => {
    expect(chartSpecPropsSchema.safeParse({ spec: spec(kind) }).success).toBe(true);
  });

  it('keeps the second value axis', () => {
    expect(chartSpecSchema.parse({ ...spec('combo'), axes: { y2: { label: 'Rate' } } }).axes).toEqual({ y2: { label: 'Rate' } });
  });

  it('rejects invalid data with a specific message', () => {
    const result = chartSpecPropsSchema.safeParse({ spec: { ...spec('combo'), series: [{ key: 'a' }] } });
    expect(result.error!.issues.map(({ message }) => message)).toEqual([
      'Cannot draw this chart: a combo chart needs at least two series: the first is drawn as bars, the second as a line.',
    ]);
    expect(chartSpecPropsSchema.safeParse({ spec: { ...spec('funnel'), data: [{ m: 'Jan', a: -1, b: 0 }] } }).success).toBe(false);
  });

  it('adds no rule to the other kinds', () => {
    expect(chartKindProblem({ spec: { ...spec('bar'), series: [] } })).toBeUndefined();
  });

  it('formats a later combo series with the second axis format', () => {
    const combo: ChartSpec = { ...spec('combo'), columns: { a: {}, b: { meaning: { kind: 'number' } } }, format: { locale: 'en-US' },
      axes: { y: { format: { locale: 'en-US', precision: 0 } }, y2: { format: { locale: 'de-DE' } } } };
    expect(formatChartColumn({ spec: combo, key: 'b', value: 1.5 })).toBe('1,5');
    expect(formatChartColumn({ spec: { ...combo, kind: 'bar' }, key: 'b', value: 1.5 })).toBe('2');
  });

  it('leaves a kind a provider does not declare to the data table', () => {
    const registry = createChartProviderRegistry({ providers: [{ id: 'plugin.basic', kinds: ['bar', 'line', 'pie'], enabled: true, load: async () => { throw new Error('unused'); } }] });
    for (const kind of ['funnel', 'heatmap', 'combo']) expect(selectChartProviders({ registry, spec: spec(kind) })).toEqual([]);
  });

  it('tells the catalog reader each data shape when a provider draws it', () => {
    const manifests = chartCatalogManifests({ providers: [{ id: 'plugin.x', kinds: ['funnel', 'heatmap', 'combo'] }] });
    const described = (id: string) => manifests.find((manifest) => manifest.id === id)!.description!;
    expect(described('plugin.x.funnel-chart')).toContain('first series only');
    expect(described('plugin.x.heatmap-chart')).toContain('one row of cells per series');
    expect(described('plugin.x.combo-chart')).toContain('axes.y2');
    for (const text of ['first series only', 'one row of cells per series', 'axes.y2']) expect(described('chart.spec')).toContain(text);
  });
});

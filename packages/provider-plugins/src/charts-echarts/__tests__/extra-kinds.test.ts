import './dom-setup.js';
import { describe, expect, it } from 'vitest';
import { getInstanceByDom } from 'echarts/core';
import type { ChartSpec } from '@jini-ai/core/contracts/charts';
import { createChartProviderRegistry } from '@jini-ai/ui/charts';
import { applyChartTheme, mountChart, type ChartDrawOutcome } from '@jini-ai/ui/charts/browser';
import { mount, supportsEChartsSpec, echartsSpecProblem, ECHARTS_KINDS, ECHARTS_PROVIDER_ID } from '../client/provider.js';
import { buildEChartsOption, CHART_SERIES_COLORS } from '../option.js';

type Series = { type: string; name: string; data: unknown[]; yAxisIndex?: number; sort?: string; tooltip?: { valueFormatter?: (value: unknown) => string } };
type Axis = { name?: string; data?: string[]; inverse?: boolean; axisLabel: { formatter?: (value: number) => string } };
type Option = {
  series: Series[]; xAxis: Axis; yAxis: Axis & Axis[]; legend: { show?: boolean };
  visualMap: { pieces: { gte: number; lt?: number; lte?: number; color: string; label: string }[] };
};
const option = (spec: ChartSpec): Option => buildEChartsOption({ spec }) as unknown as Option;

const funnel: ChartSpec = {
  kind: 'funnel', categoryKey: 'stage', series: [{ key: 'users', label: 'Users' }, { key: 'ignored' }],
  data: [{ stage: 'Visit', users: 1000, ignored: -1 }, { stage: 'Sign up', users: 400 }, { stage: 'Pay', users: 0 }],
};
const heatmap: ChartSpec = {
  kind: 'heatmap', categoryKey: 'day', series: [{ key: 'am', label: 'Morning' }, { key: 'pm' }],
  data: [{ day: 'Mon', am: 0, pm: 10 }, { day: 'Tue', am: null, pm: 5 }],
};
const combo: ChartSpec = {
  kind: 'combo', categoryKey: 'month',
  series: [{ key: 'revenue', label: 'Revenue' }, { key: 'margin', label: 'Margin' }, { key: 'growth' }],
  data: [{ month: 'Jan', revenue: 1200, margin: 0.2, growth: 0.1 }, { month: 'Feb', revenue: 1500, margin: null, growth: 0.3 }],
  axes: { y: { label: 'USD' }, y2: { label: 'Share', format: { style: 'percent', locale: 'en-US' } } },
};
const SPECS = { funnel, heatmap, combo };

describe('funnel option', () => {
  it('draws one slice per category from the first series, in row order, with a category legend', () => {
    const result = option(funnel);
    expect(result.series).toHaveLength(1);
    expect(result.series[0]).toMatchObject({ type: 'funnel', name: 'Users', sort: 'none', data: [{ name: 'Visit', value: 1000 }, { name: 'Sign up', value: 400 }, { name: 'Pay', value: 0 }] });
    expect(result.xAxis).toBeUndefined();
  });

  it('omits a row whose column declares a gap', () => {
    const result = option({ ...funnel, columns: { users: { missing: 'gap' } }, data: [{ stage: 'A', users: 2 }, { stage: 'B', users: null }] });
    expect(result.series[0]!.data).toEqual([{ name: 'A', value: 2 }]);
  });
});

describe('heatmap option', () => {
  it('puts categories across, series down, and one cell per value', () => {
    const result = option(heatmap);
    expect(result.xAxis.data).toEqual(['Mon', 'Tue']);
    expect(result.yAxis).toMatchObject({ data: ['Morning', 'pm'], inverse: true });
    expect(result.series[0]!.data).toEqual([
      { name: 'Morning · Mon', value: [0, 0, 0] }, { name: 'pm · Mon', value: [0, 1, 10] }, { name: 'pm · Tue', value: [1, 1, 5] },
    ]);
    expect(result.legend.show).toBe(false);
  });

  it('shades five theme-colored bands from the lowest value to the highest, used as the legend', () => {
    const { pieces } = option(heatmap).visualMap;
    expect(pieces.map(({ gte, lt, lte, label }) => [gte, lt ?? lte, label])).toEqual([
      [0, 2, '0 – 2'], [2, 4, '2 – 4'], [4, 6, '4 – 6'], [6, 8, '6 – 8'], [8, 10, '8 – 10'],
    ]);
    const base = CHART_SERIES_COLORS[0];
    expect(pieces.map(({ color }) => color)).toEqual([
      ...[15, 35, 55, 75].map((percent) => `color-mix(in srgb, ${base} ${percent}%, var(--jini-chart-surface, var(--jini-bg, #ffffff)))`),
      base,
    ]);
  });

  it('uses one band for equal values, the first series color and the value format', () => {
    const result = option({ ...heatmap, series: [{ key: 'pm', color: '#123456' }], data: [{ day: 'Mon', pm: 0.5 }], format: { style: 'percent', locale: 'en-US' } });
    expect(result.visualMap.pieces).toEqual([{ gte: 0.5, lte: 0.5, color: '#123456', label: '50%' }]);
    expect(result.series[0]!.tooltip!.valueFormatter!([0, 0, 0.5])).toBe('50%');
  });
});

describe('combo option', () => {
  it('draws the first series as bars on the left axis and the rest as lines on the right', () => {
    const result = option(combo);
    expect(result.series.map(({ type, yAxisIndex }) => [type, yAxisIndex])).toEqual([['bar', 0], ['line', 1], ['line', 1]]);
    expect(result.series[1]!.data).toEqual([0.2, null]);
    expect(result.yAxis.map(({ name }) => name)).toEqual(['USD', 'Share']);
    expect(result.yAxis[1]!.axisLabel.formatter!(0.25)).toBe('25%');
    expect(result.series[1]!.tooltip!.valueFormatter!(0.2)).toBe('20%');
    // The unformatted left axis keeps ECharts' own number text.
    expect(result.series[0]!.tooltip).toEqual({});
  });

  it('formats each axis from its own declared column meaning', () => {
    const result = option({ ...combo, axes: {}, columns: {
      revenue: { meaning: { kind: 'currency', code: 'USD' } }, margin: { meaning: { kind: 'percent', scale: 'whole' } },
    }, series: combo.series.slice(0, 2), data: [{ month: 'Jan', revenue: 5, margin: 40 }] });
    expect(result.series[0]!.tooltip!.valueFormatter!(5)).toContain('$');
    expect(result.series[1]!.data).toEqual([40]);
    expect(result.series[1]!.tooltip!.valueFormatter!(40)).toBe('40%');
  });
});

describe('admission and refusal reasons', () => {
  const bad: [string, ChartSpec, string][] = [
    ['funnel negative', { ...funnel, data: [{ stage: 'A', users: -1 }] }, 'data row 1, column "users" must be a number of zero or more'],
    ['funnel missing', { ...funnel, data: [{ stage: 'A' }] }, 'data row 1, column "users" must be a number of zero or more'],
    ['funnel all zero', { ...funnel, data: [{ stage: 'A', users: 0 }] }, 'a funnel chart needs a value above zero in column "users"'],
    ['heatmap text', { ...heatmap, data: [{ day: 'Mon', am: 'x', pm: 1 }] }, 'data row 1, column "am" must be a finite number or null'],
    ['heatmap empty', { ...heatmap, data: [] }, 'a heatmap chart needs at least one data row'],
    ['heatmap all gaps', { ...heatmap, data: [{ day: 'Mon', am: null, pm: null }] }, 'a heatmap chart needs at least one number to draw'],
    ['combo one series', { ...combo, series: [{ key: 'revenue' }] }, 'a combo chart needs at least two series: the first is drawn as bars, the second as a line'],
    ['combo no category', { ...combo, categoryKey: undefined }, 'a combo chart needs a categoryKey'],
    ['heatmap no series', { ...heatmap, series: [] }, 'a heatmap chart needs at least one series'],
    ['bad y2 locale', { ...combo, axes: { y2: { format: { locale: '!' } } } }, 'a format locale is not a valid language tag'],
  ];
  it.each(bad)('refuses %s with its reason', (_name, spec, reason) => {
    expect(supportsEChartsSpec({ spec })).toBe(false);
    expect(echartsSpecProblem({ spec })).toBe(reason);
    const element = document.createElement('div');
    expect(() => mount({ element, spec, theme: { mode: 'light' }, applyTheme: applyChartTheme })).toThrow(`Refused: ${reason}.`);
  });

  it('gives no detailed reason for the older kinds', () => {
    expect(echartsSpecProblem({ spec: { ...funnel, kind: 'pie', data: [] } })).toBeUndefined();
  });
});

describe('drawing through the chart host', () => {
  const registry = () => createChartProviderRegistry({ providers: [{ id: ECHARTS_PROVIDER_ID, kinds: ECHARTS_KINDS, enabled: true, load: async () => ({ mount }) }] });

  it.each(Object.entries(SPECS))('draws %s as themed SVG in dark mode and replaces it on a kind change', async (kind, spec) => {
    const element = document.createElement('div'); document.body.append(element);
    const chart = mountChart({ element, spec, registry: registry() }, { theme: { mode: 'dark' } });
    await chart.ready;
    expect(element.dataset.chartTheme).toBe('dark');
    expect(element.querySelector<HTMLElement>('[data-chart-fallback]')!.hidden).toBe(true);
    // Theme colors reach the drawing as CSS variables, so a theme switch repaints them.
    expect(element.querySelector('svg')!.innerHTML).toContain('var(--jini-chart-1');
    await chart.update({ spec: { kind: 'bar', categoryKey: spec.categoryKey!, series: [{ key: spec.series[0]!.key }], data: spec.data } });
    const held = getInstanceByDom(element.querySelector<HTMLElement>('.jini-chart-surface')!)!.getOption() as { series: { type: string }[]; visualMap?: unknown[] };
    expect(held.series.map(({ type }) => type)).toEqual(['bar']);
    expect(held.visualMap ?? []).toHaveLength(0);
    await chart.update({ spec });
    expect(element.querySelector<HTMLElement>('[data-chart-fallback]')!.hidden).toBe(true);
    expect(kind).toBe(spec.kind);
    chart.destroy({});
  });

  it('keeps the data table and reports the reason for invalid data', async () => {
    const element = document.createElement('div'); document.body.append(element);
    const outcomes: ChartDrawOutcome[] = [];
    const chart = mountChart({ element, spec: { ...combo, series: [{ key: 'revenue' }] }, registry: registry() }, { onSettled: (outcome) => outcomes.push(outcome) });
    await chart.ready;
    expect(element.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(outcomes).toEqual([{ renderStatus: 'table', reason: expect.stringContaining('a combo chart needs at least two series') }]);
    chart.destroy({});
  });
});

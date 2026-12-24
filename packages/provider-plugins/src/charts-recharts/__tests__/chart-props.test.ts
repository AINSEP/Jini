import { describe, expect, it } from 'vitest';
import type { ChartSpec } from '@jini-ai/core/contracts/charts';
import { cartesianChartProps, optionalProp, pieSlices, sharedChartProps, specFormat } from '../chart-props.js';

const base: ChartSpec = { kind: 'bar', categoryKey: 'c', series: [{ key: 'a' }, { key: 'b', label: 'B', color: 'red' }], data: [{ c: 'x', a: 1, b: 2 }, { c: null, a: 3, b: 4 }] } as unknown as ChartSpec;

describe('optionalProp', () => {
  it('omits an absent value and keeps a present one (including falsy ones)', () => {
    expect(optionalProp('k', undefined)).toEqual({});
    expect('k' in optionalProp('k', undefined)).toBe(false);
    expect(optionalProp('k', 0)).toEqual({ k: 0 });
    expect(optionalProp('k', '')).toEqual({ k: '' });
  });
});

describe('specFormat', () => {
  it('prefers the y axis format, then the chart format, else nothing', () => {
    const y = { notation: 'compact' } as const;
    const chart = { locale: 'fr-FR' } as const;
    expect(specFormat({ ...base, axes: { y: { format: y } }, format: chart } as ChartSpec)).toBe(y);
    expect(specFormat({ ...base, format: chart } as ChartSpec)).toBe(chart);
    expect(specFormat(base)).toBeUndefined();
  });
});

describe('sharedChartProps', () => {
  it('names the value key from the first series and carries only what the spec supplied', () => {
    expect(sharedChartProps(base)).toEqual({ data: base.data, categoryKey: 'c', valueKey: 'a' });
  });
  it('carries series color and label, title, description and format when supplied', () => {
    const spec = { ...base, series: [{ key: 'b', label: 'B', color: 'red' }], title: 'T', description: 'D', format: { locale: 'fr-FR' } } as unknown as ChartSpec;
    expect(sharedChartProps(spec)).toEqual({ data: base.data, categoryKey: 'c', valueKey: 'b', color: 'red', label: 'B', title: 'T', description: 'D', format: { locale: 'fr-FR' } });
  });
});

describe('pieSlices', () => {
  it('names each slice by its category (empty when missing) and reads the first series', () => {
    expect(pieSlices(base)).toEqual([{ name: 'x', value: 1 }, { name: '', value: 3 }]);
  });
});

describe('cartesianChartProps', () => {
  it('passes every series and omits axis titles the spec lacks', () => {
    const props = cartesianChartProps(base);
    expect(props.series).toBe(base.series);
    expect('xAxisLabel' in props).toBe(false);
    expect('yAxisLabel' in props).toBe(false);
  });
  it('adds the axis titles the spec supplies', () => {
    const props = cartesianChartProps({ ...base, axes: { x: { label: 'X' }, y: { label: 'Y' } } } as ChartSpec);
    expect(props).toMatchObject({ xAxisLabel: 'X', yAxisLabel: 'Y' });
  });
});

it('projects text dates and missing values to the category and point data', () => {
  const props = cartesianChartProps({
    kind: 'line', categoryKey: 'day', series: [{ key: 'cost' }, { key: 'refund' }],
    data: [{ day: '2026-02-03', cost: -12.5 }], format: { locale: 'en-US' },
    columns: {
      day: { meaning: { kind: 'date' } },
      cost: { meaning: { kind: 'currency', code: 'USD' } },
      refund: { meaning: { kind: 'currency', code: 'USD' }, missing: 'gap' },
    },
  });
  expect(props.data).toEqual([{ day: 'Feb 3, 2026', cost: -12.5, refund: null }]);
});

it('plots percent series declared on different scales on one scale', () => {
  const props = cartesianChartProps({
    kind: 'bar', categoryKey: 'month', series: [{ key: 'part' }, { key: 'share' }],
    data: [{ month: 'Jan', part: 0.5, share: 50 }],
    columns: { part: { meaning: { kind: 'percent', scale: 'fraction' } }, share: { meaning: { kind: 'percent', scale: 'whole' } } },
  });
  expect(props.data).toEqual([{ month: 'Jan', part: 0.5, share: 0.5 }]);
  expect(props.columnSpec?.columns?.share?.meaning).toEqual({ kind: 'percent', scale: 'fraction' });
});

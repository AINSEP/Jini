import { describe, expect, it } from 'vitest';
import { CHART_PRIMARY_COLOR, CHART_SERIES_COLORS } from '../chart-tokens.js';
import { chartTickFormatter, createChartConfig, createTickFormatter, formatChartValue, wholeNumberTicks } from '../chart-config.js';

describe('chart config', () => {
  it('exports all fourteen host-overridable series tokens in the private provider implementation', () => {
    expect(CHART_SERIES_COLORS).toEqual([
      'var(--jini-chart-1, var(--jini-chart-default-1))',
      'var(--jini-chart-2, var(--jini-chart-default-2))',
      'var(--jini-chart-3, var(--jini-chart-default-3))',
      'var(--jini-chart-4, var(--jini-chart-default-4))',
      'var(--jini-chart-5, var(--jini-chart-default-5))',
      'var(--jini-chart-6, var(--jini-chart-default-6))',
      'var(--jini-chart-7, var(--jini-chart-default-7))',
      'var(--jini-chart-8, var(--jini-chart-default-8))',
      'var(--jini-chart-9, var(--jini-chart-default-9))',
      'var(--jini-chart-10, var(--jini-chart-default-10))',
      'var(--jini-chart-11, var(--jini-chart-default-11))',
      'var(--jini-chart-12, var(--jini-chart-default-12))',
      'var(--jini-chart-13, var(--jini-chart-default-13))',
      'var(--jini-chart-14, var(--jini-chart-default-14))',
    ]);
    expect(CHART_PRIMARY_COLOR).toBe(CHART_SERIES_COLORS[0]);
  });
  it('assigns CSS variable colors in series order while retaining duplicate labels and zero values', () => {
    const series = Object.freeze([
      Object.freeze({ key: 'slice-0', label: 'Repeated', value: 0 }),
      Object.freeze({ key: 'slice-1', label: 'Repeated', value: 25 }),
    ]);
    expect(createChartConfig({ series })).toEqual({
      'slice-0': { label: 'Repeated', value: 0, color: 'var(--jini-chart-1, var(--jini-chart-default-1))' },
      'slice-1': { label: 'Repeated', value: 25, color: 'var(--jini-chart-2, var(--jini-chart-default-2))' },
    });
    expect(series).toEqual([{ key: 'slice-0', label: 'Repeated', value: 0 }, { key: 'slice-1', label: 'Repeated', value: 25 }]);
  });

  it('preserves the legacy single-color override for every series', () => {
    expect(createChartConfig({ series: [{ key: 'a', label: 'A' }, { key: 'b', label: 'B' }] }, { color: 'var(--brand)' })).toEqual({
      a: { label: 'A', color: 'var(--brand)' },
      b: { label: 'B', color: 'var(--brand)' },
    });
  });

  it('repeats the fourteen-slot palette for larger datasets, telling each repeat apart by a second cue', () => {
    const config = createChartConfig({ series: Array.from({ length: 43 }, (_, index) => ({ key: `series-${index}`, label: String(index) })) });
    expect(config['series-13']?.color).toBe('var(--jini-chart-14, var(--jini-chart-default-14))');
    expect(config['series-13']).not.toHaveProperty('cue');
    expect(config['series-14']?.color).toBe('var(--jini-chart-1, var(--jini-chart-default-1))');
    expect(config['series-14']?.cue).toEqual({ dash: '8 3', shape: 'diamond' });
    expect(config['series-28']?.cue).toEqual({ dash: '8 3 2 3', shape: 'triangle' });
    expect(config['series-42']?.cue).toEqual({ dash: '8 3 2 3 2 3', shape: 'square' });
  });

  it('supports arbitrary agent keys without treating prototype properties as config entries', () => {
    const config = createChartConfig({ series: [{ key: '__proto__', label: 'Revenue' }] });
    expect(Object.hasOwn(config, '__proto__')).toBe(true);
    expect(config['__proto__']).toEqual({ label: 'Revenue', color: 'var(--jini-chart-1, var(--jini-chart-default-1))' });
    expect(Object.hasOwn(config, 'constructor')).toBe(false);
    expect(createChartConfig({ series: [] })).toEqual({});
  });
});

describe('chart value formatting', () => {
  it.each([
    [1234.567, '1,234.567'],
    [-1234.5, '-1,234.5'],
    [0, '0'],
    [0.00001, '0.00001'],
    ['001', '001'],
    [null, ''],
    [undefined, ''],
  ])('formats %s without losing precision or coercing categories', (value, expected) => {
    expect(formatChartValue({ value })).toBe(expected);
  });

  it('uses compact notation for axis ticks and donut totals', () => {
    expect(chartTickFormatter(1250)).toBe('1.3K');
    expect(chartTickFormatter(-2500000)).toBe('-2.5M');
    expect(formatChartValue({ value: 12000 }, { notation: 'compact' })).toBe('12K');
  });
});

// Owner bugs 2026-11-01 (CMS host 6ca90820a, 194095b1a): whole counts got fractional ticks and a 0–4 axis for a max of 1.
describe('whole-number y ticks', () => {
  const rows = (values: readonly unknown[]) => values.map((count) => ({ count }));
  it.each([
    [[1, 0], 2],
    [[2, 1, 0], 3],
    [[0, 0], 2],
    [[3], 4],
    [[12, 40, 7], 5],
    // The span runs from zero, so all-negative and mixed-sign counts still count the zero tick.
    [[-2, -1], 3],
    [[-1, 2], 4],
  ])('integer data %j gets integer ticks, %i of them', (values, tickCount) => {
    expect(wholeNumberTicks({ data: rows(values), valueKey: 'count' })).toEqual({ allowDecimals: false, tickCount });
  });

  it.each([[[0.2, 0.5, 0.9]], [[1, 2.5]], [['3', 4]], [[1, undefined]]])('keeps the Recharts defaults for %j', (values) => {
    expect(wholeNumberTicks({ data: rows(values), valueKey: 'count' })).toEqual({ allowDecimals: true });
  });
});

it('formats a total and its parts to the same precision', () => {
  const format = { notation: 'standard', precision: 0 } as const;
  expect(formatChartValue({ value: 1234.56 }, { notation: 'compact', format })).toBe('1,235');
  expect(formatChartValue({ value: 1234.56 }, { format })).toBe('1,235');
});

it('formats fractional rates as percentages in labels and axis ticks', () => {
  const format = { style: 'percent' } as const;
  expect(formatChartValue({ value: 0.0312 }, { format })).toBe('3.12%');
  expect(createTickFormatter({ format })(0.0312)).toBe('3.12%');
});

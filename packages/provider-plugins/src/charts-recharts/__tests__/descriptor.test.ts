import { expect, it } from 'vitest';
import type { ChartSpec } from '@jini-ai/core/contracts/charts';
import { rechartsCellProblem, supportsRechartsSpec } from '../descriptor.js';

const data: ChartSpec['data'] = [{ week: 'one', total: 2 }, { week: 'two', total: -3 }, { week: 'three', total: 0 }];
const base: ChartSpec = { kind: 'bar', categoryKey: 'week', series: [{ key: 'total' }], data };

it('admits signed cartesian numbers but not missing or nonfinite series values', () => {
  expect(supportsRechartsSpec({ spec: base })).toBe(true);
  expect(supportsRechartsSpec({ spec: { ...base, data: [] } })).toBe(false);
  const invalidRows: ChartSpec['data'] = [{ week: 'two' }, { week: 'two', total: '3' }, { week: 'two', total: Infinity }];
  for (const middle of invalidRows) {
    expect(supportsRechartsSpec({ spec: { ...base, data: [data[0]!, middle, data[2]!] } })).toBe(false);
  }
});

it('admits axis labels and number formats, which the renderer now draws', () => {
  expect(supportsRechartsSpec({ spec: { ...base, axes: { x: { label: 'Week' }, y: { label: 'Orders' } } } })).toBe(true);
  expect(supportsRechartsSpec({ spec: { ...base, format: { locale: 'en-US', notation: 'compact' } } })).toBe(true);
  expect(supportsRechartsSpec({ spec: { ...base, axes: { y: { format: { locale: 'de-DE' } } } } })).toBe(true);
});

const twoSeries: ChartSpec = { ...base, series: [{ key: 'total', label: 'Spend' }, { key: 'clicks', label: 'Clicks' }], data: [{ week: 'one', total: 2, clicks: 5 }, { week: 'two', total: 3, clicks: 1 }] };

it('admits multi-series bar and line charts when every series is finite numbers', () => {
  expect(supportsRechartsSpec({ spec: twoSeries })).toBe(true);
  expect(supportsRechartsSpec({ spec: { ...twoSeries, kind: 'line' } })).toBe(true);
  expect(supportsRechartsSpec({ spec: { ...twoSeries, data: [{ week: 'one', total: 2, clicks: 5 }, { week: 'two', total: 3, clicks: '1' }] } })).toBe(false);
  expect(supportsRechartsSpec({ spec: { ...twoSeries, data: [{ week: 'one', total: 2, clicks: 5 }, { week: 'two', total: 3 }] } })).toBe(false);
});

it('still declines a multi-series pie and a spec with no series', () => {
  expect(supportsRechartsSpec({ spec: { ...twoSeries, kind: 'pie' } })).toBe(false);
  expect(supportsRechartsSpec({ spec: { ...base, series: [] } })).toBe(false);
});

it('draws a null cell as a gap, and names the row and column of a cell it refuses', () => {
  const withMiddle = (total: ChartSpec['data'][number][string]): ChartSpec => ({ ...base, data: [data[0]!, { week: 'two', total }, data[2]!] });
  expect(supportsRechartsSpec({ spec: withMiddle(null) })).toBe(true);
  expect(supportsRechartsSpec({ spec: { ...base, data: [{ week: 'one', total: null }] } })).toBe(false);
  expect(supportsRechartsSpec({ spec: { ...withMiddle(null), kind: 'pie' } })).toBe(false);
  for (const bad of ['3', NaN]) {
    expect(supportsRechartsSpec({ spec: withMiddle(bad) })).toBe(false);
    expect(rechartsCellProblem({ spec: withMiddle(bad) })).toBe('data row 2, column "total" must be a finite number or null');
  }
});

it.each(['funnel', 'heatmap', 'combo'])('declines %s, so the host shows the data table', (kind) => {
  expect(supportsRechartsSpec({ spec: { ...twoSeries, kind } })).toBe(false);
});

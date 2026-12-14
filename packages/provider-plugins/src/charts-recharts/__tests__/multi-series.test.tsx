import './dom-setup.js';
/**
 * Owner report 2026-12-14: the Open Marketing assistant always sets `axes`, and often charts two
 * series (spend + clicks). The provider declined both (the host fell back to a data table). These
 * mount through the provider's browser entry, as the host does.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act } from '@testing-library/react';
import type { ChartInstance, ChartSpec } from '@jini-ai/core/contracts/charts';
import { mount as providerMount } from '../client/provider.js';

const applyTheme = ({ element }: { element: HTMLElement }) => { element.dataset.chartTheme = 'light'; };

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.id === 'recharts_measurement_span' ? (this.textContent ?? '').length * 7 : 600;
    const height = this.id === 'recharts_measurement_span' ? 14 : 300;
    return { width, height, top: 0, left: 0, bottom: height, right: width, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
});
afterEach(() => { vi.restoreAllMocks(); });

const data = [
  { channel: 'LinkedIn', spend: 1834.5, clicks: 1100 },
  { channel: 'Pinterest', spend: 1210, clicks: 640 },
  { channel: 'Google Ads', spend: 2480, clicks: 1930 },
];
const spec = (overrides: Partial<ChartSpec>): ChartSpec => ({
  kind: 'bar', categoryKey: 'channel', data, series: [{ key: 'spend', label: 'Spend' }, { key: 'clicks', label: 'Clicks' }], ...overrides,
});

async function draw(input: ChartSpec): Promise<{ element: HTMLElement; destroy: () => void }> {
  const element = document.createElement('div');
  document.body.append(element);
  let instance!: ChartInstance;
  act(() => { instance = providerMount({ element, spec: input, theme: { mode: 'light' }, applyTheme }); });
  await instance.ready;
  return { element, destroy: () => { act(() => instance.destroy({})); element.remove(); } };
}

it('draws one bar per row for every series of a multi-series bar chart, and names both in the legend', async () => {
  const { element, destroy } = await draw(spec({}));
  expect(element.querySelectorAll('.recharts-bar')).toHaveLength(2);
  expect(element.querySelectorAll('.recharts-bar-rectangle')).toHaveLength(6);
  const legend = Array.from(element.querySelectorAll('.jini-chart-legend-item')).map((item) => item.textContent);
  expect(legend).toEqual(['Spend', 'Clicks']);
  destroy();
});

it('draws one line per series of a multi-series line chart', async () => {
  const { element, destroy } = await draw(spec({ kind: 'line' }));
  expect(element.querySelectorAll('.recharts-line-curve')).toHaveLength(2);
  destroy();
});

it.each(['bar', 'line'] as const)('titles both axes of a %s chart from axes.x.label and axes.y.label', async (kind) => {
  const { element, destroy } = await draw(spec({ kind, axes: { x: { label: 'Channel' }, y: { label: 'Spend (USD)' } } }));
  const labels = Array.from(element.querySelectorAll('.recharts-label')).map((node) => node.textContent);
  expect(labels).toContain('Channel');
  expect(labels).toContain('Spend (USD)');
  destroy();
});

it('draws no axis title when the spec sets none', async () => {
  const { element, destroy } = await draw(spec({}));
  expect(element.querySelectorAll('.recharts-label')).toHaveLength(0);
  destroy();
});

it('formats ticks and tooltip values with the spec format (standard notation keeps thousands separators)', async () => {
  const { element, destroy } = await draw(spec({ format: { locale: 'en-US', notation: 'standard' } }));
  const ticks = Array.from(element.querySelectorAll('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value')).map((node) => node.textContent ?? '');
  expect(ticks.some((tick) => /^\d,\d{3}$/.test(tick)), ticks.join(' | ')).toBe(true);
  expect(ticks.some((tick) => tick.endsWith('K')), ticks.join(' | ')).toBe(false);
  destroy();
});

it('lets axes.y.format override the chart-wide format', async () => {
  const { element, destroy } = await draw(spec({ format: { notation: 'standard' }, axes: { y: { format: { notation: 'compact' } } } }));
  const ticks = Array.from(element.querySelectorAll('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value')).map((node) => node.textContent ?? '');
  expect(ticks.some((tick) => tick.endsWith('K')), ticks.join(' | ')).toBe(true);
  destroy();
});

it('does not throw when mounting valid axes, format and multi-series specs', async () => {
  for (const kind of ['bar', 'line'] as const) {
    const { destroy } = await draw(spec({ kind, axes: { x: { label: 'Channel' }, y: { label: 'Amount', format: { locale: 'de-DE' } } }, format: { notation: 'compact' } }));
    destroy();
  }
});

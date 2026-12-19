import './dom-setup.js';
/**
 * Owner report 2026-12-14: y axes showed compact odd steps ("1.1K", steps of 350) because Recharts
 * picked its own ticks. The provider now chooses 1/2/5 x 10^n steps itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from '@testing-library/react';
import type { ChartInstance, ChartSpec } from '@jini-ai/core/contracts/charts';
import { niceYAxis } from '../chart-config.js';
import { mount as providerMount } from '../client/provider.js';

const applyTheme = ({ element }: { element: HTMLElement }) => { element.dataset.chartTheme = 'light'; };
const rows = (...columns: readonly (readonly number[])[]) => columns[0]!.map((_, index) => Object.fromEntries(columns.map((column, c) => [`v${c}`, column[index]])));

/** Mantissa (1, 2 or 5) of a step, from its decimal digits, so 0.2 and 2000 both read as 2. */
const mantissa = (step: number): number => Number(step.toExponential().split('e')[0]);

describe('niceYAxis', () => {
  it('uses 500-wide steps for spend up to 2,480 and covers the data', () => {
    expect(niceYAxis({ data: rows([1834.5, 1210, 2480, 990, 1520, 610]), valueKeys: ['v0'] })).toEqual({ ticks: [0, 500, 1000, 1500, 2000, 2500], domain: [0, 2500] });
  });

  it('spans every series, so a larger second series sets the top', () => {
    expect(niceYAxis({ data: rows([10, 20], [900, 4100]), valueKeys: ['v0', 'v1'] })?.domain).toEqual([0, 5000]);
  });

  it('never picks an odd step such as 350 for a 1,400 maximum', () => {
    expect(niceYAxis({ data: rows([200, 1400]), valueKeys: ['v0'] })?.ticks).toEqual([0, 500, 1000, 1500]);
  });

  it.each([[[3, 7, 9]], [[0.2, 0.5, 0.9]], [[12, 40, 7]], [[1834, 99999]], [[0.0031, 0.0094]], [[-350, 1100]], [[1234567, 7654321]]])(
    'steps by 1, 2 or 5 x 10^n and keeps at most 6 ticks for %j',
    (values) => {
      const { ticks } = niceYAxis({ data: rows(values), valueKeys: ['v0'] })!;
      const step = ticks[1]! - ticks[0]!;
      expect([1, 2, 5]).toContain(mantissa(step));
      expect(ticks.length).toBeLessThanOrEqual(6);
      for (let i = 1; i < ticks.length; i += 1) expect(ticks[i]! - ticks[i - 1]!).toBeCloseTo(step, 9);
      expect(ticks[0]!).toBeLessThanOrEqual(Math.min(0, ...values));
      expect(ticks.at(-1)!).toBeGreaterThanOrEqual(Math.max(0, ...values));
    },
  );

  it.each([[[1, 0], [0, 1]], [[1, 3, 2], [0, 1, 2, 3]], [[0, 0], [0, 1]], [[-1, 2], [-1, 0, 1, 2]], [[12, 40, 7], [0, 10, 20, 30, 40]]])(
    'whole counts %j get whole ticks %j',
    (values, ticks) => {
      expect(niceYAxis({ data: rows(values), valueKeys: ['v0'] })?.ticks).toEqual(ticks);
    },
  );

  it('keeps fractional steps for fractional data', () => {
    expect(niceYAxis({ data: rows([0.2, 0.5, 0.9]), valueKeys: ['v0'] })?.ticks).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
  });

  it('declines (leaving Recharts defaults) when a value is not a finite number', () => {
    expect(niceYAxis({ data: [{ v0: 1 }, { v0: '3' }], valueKeys: ['v0'] })).toBeUndefined();
    expect(niceYAxis({ data: [], valueKeys: ['v0'] })).toBeUndefined();
  });
});

describe('y axis in a mounted chart', () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const width = this.id === 'recharts_measurement_span' ? (this.textContent ?? '').length * 7 : 600;
      const height = this.id === 'recharts_measurement_span' ? 14 : 300;
      return { width, height, top: 0, left: 0, bottom: height, right: width, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  async function yTicks(spec: ChartSpec): Promise<string[]> {
    const element = document.createElement('div');
    document.body.append(element);
    let instance!: ChartInstance;
    act(() => { instance = providerMount({ element, spec, theme: { mode: 'light' }, applyTheme }); });
    await instance.ready;
    await vi.waitFor(() => expect(element.querySelector('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value')).not.toBeNull());
    const ticks = Array.from(element.querySelectorAll('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value')).map((node) => node.textContent ?? '');
    act(() => instance.destroy({}));
    element.remove();
    return ticks;
  }
  const data = [1834.5, 1210, 2480, 990, 1520, 610].map((spend, index) => ({ channel: `c${index}`, spend, clicks: spend * 0.6 }));

  it.each(['bar', 'line'] as const)('a %s chart of spend up to 2,480 labels 0, 500, 1K, 1.5K, 2K, 2.5K', async (kind) => {
    expect(await yTicks({ kind, categoryKey: 'channel', data, series: [{ key: 'spend' }] })).toEqual(['0', '500', '1K', '1.5K', '2K', '2.5K']);
  });

  it.each(['bar', 'line'] as const)('a multi-series %s chart takes its ticks from every series', async (kind) => {
    const bigger = data.map((row) => ({ ...row, clicks: row.clicks * 10 }));
    expect(await yTicks({ kind, categoryKey: 'channel', data: bigger, series: [{ key: 'spend' }, { key: 'clicks' }] })).toEqual(['0', '5K', '10K', '15K']);
  });

  it('writes full numbers when the spec asks for standard notation', async () => {
    expect(await yTicks({ kind: 'bar', categoryKey: 'channel', data, series: [{ key: 'spend' }], format: { notation: 'standard' } })).toEqual(['0', '500', '1,000', '1,500', '2,000', '2,500']);
  });
});

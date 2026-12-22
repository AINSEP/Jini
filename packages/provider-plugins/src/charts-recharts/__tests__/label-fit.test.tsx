import './dom-setup.js';
/**
 * Owner report 2026-12-14: category labels were cut to "Linke…" / "Pinter…" although they fit their
 * band. The slot gave each label its band less 4px and the axis was always sized for three lines.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { valueAxisSpec } from '../axes.js';
import { estimateTextWidth, planCategoryLabels, yAxisWidth } from '../label-fit.js';
import { BarChart } from '../bar-chart.js';
import { LineChart } from '../line-chart.js';

describe('estimateTextWidth', () => {
  it('measures narrow letters narrower than wide ones, and scales with the font size', () => {
    expect(estimateTextWidth({ text: 'iiii', fontSize: 12 })).toBeLessThan(estimateTextWidth({ text: 'mmmm', fontSize: 12 }));
    expect(estimateTextWidth({ text: 'Spend', fontSize: 24 })).toBeCloseTo(2 * estimateTextWidth({ text: 'Spend', fontSize: 12 }), 6);
    expect(estimateTextWidth({ text: '', fontSize: 12 })).toBe(0);
  });
});

describe('planCategoryLabels', () => {
  it('keeps one line at the full size when every label fits its slot', () => {
    expect(planCategoryLabels({ labels: ['LinkedIn', 'Pinterest', 'TikTok'], slot: 70 })).toMatchObject({ fontSize: 12, lines: 1 });
  });

  it('wraps a multi-word label onto the lines it needs, never more than three', () => {
    expect(planCategoryLabels({ labels: ['Google Ads', 'Pinterest'], slot: 50 })).toMatchObject({ lines: 2 });
    expect(planCategoryLabels({ labels: ['one two three four five six seven eight nine'], slot: 40 }).lines).toBe(3);
  });

  it('shrinks the type a little before it would cut a word that nearly fits', () => {
    const wide = estimateTextWidth({ text: 'Instagram', fontSize: 12 });
    const plan = planCategoryLabels({ labels: ['Instagram'], slot: wide - 3 });
    expect(plan.fontSize).toBeLessThan(12);
    expect(plan.fontSize).toBeGreaterThanOrEqual(10);
  });

  it('keeps the full size when even the smallest type could not fit a word, so it ends in an ellipsis', () => {
    expect(planCategoryLabels({ labels: ['Internationalization'], slot: 30 }).fontSize).toBe(12);
  });

  it('sizes the axis to the lines used instead of always reserving three', () => {
    const one = planCategoryLabels({ labels: ['Jan'], slot: 60 });
    const three = planCategoryLabels({ labels: ['one two three four five six seven eight nine'], slot: 40 });
    expect(one.height).toBeLessThan(three.height);
    expect(three.height).toBe(58);
  });
});

describe('yAxisWidth', () => {
  it('fits the widest formatted tick, plus the axis title when there is one', () => {
    const narrow = yAxisWidth({ tickTexts: ['0', '500'], hasTitle: false });
    const wide = yAxisWidth({ tickTexts: ['0', '1,000,000'], hasTitle: false });
    expect(wide).toBeGreaterThanOrEqual(estimateTextWidth({ text: '1,000,000', fontSize: 12 }));
    expect(wide).toBeGreaterThan(narrow);
    expect(yAxisWidth({ tickTexts: ['0', '500'], hasTitle: true })).toBeGreaterThan(narrow);
  });
});

describe('value axis tick room', () => {
  it('fits digits wider than the estimate between the chart edge and the tick', () => {
    const { width, props } = valueAxisSpec({ nice: { ticks: [0, 200], domain: [0, 200] }, format: undefined, title: undefined });
    // Recharts ends the text at width - tickMargin - tick length (6); Inter draws "200" at 0.64em per digit.
    expect(width - (props as { tickMargin: number }).tickMargin - 6).toBeGreaterThanOrEqual(3 * 0.64 * 12);
  });
});

describe('category labels in a mounted chart', () => {
  // 5.5px per character is a realistic 12px sans-serif; the suite's 7px stub is deliberately generous.
  function layout(frameWidth: number): void {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.id === 'recharts_measurement_span') {
        const width = (this.textContent ?? '').length * 5.5;
        return { width, height: 14, top: 0, left: 0, bottom: 14, right: width, x: 0, y: 0, toJSON: () => {} };
      }
      return { width: frameWidth, height: 300, top: 0, left: 0, bottom: 300, right: frameWidth, x: 0, y: 0, toJSON: () => {} };
    });
  }
  beforeEach(() => layout(360));
  afterEach(() => { vi.restoreAllMocks(); });

  const channels = ['LinkedIn', 'Pinterest', 'Facebook', 'Instagram', 'TikTok', 'YouTube'];
  const data = channels.map((channel, index) => ({ channel, spend: 100 * (index + 1) }));
  const shown = (container: HTMLElement) => Array.from(container.querySelectorAll('.recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value')).map((tick) => (tick.textContent ?? '').replace(/ /g, ' '));

  it('bar chart: every label that fits its band is shown whole, not cut to "Link…"', () => {
    const { container } = render(<BarChart data={data} categoryKey="channel" valueKey="spend" />);
    expect(shown(container)).toEqual(channels);
  });

  it('line chart: the same labels are shown whole, one line each', () => {
    layout(460);
    const { container } = render(<LineChart data={data} categoryKey="channel" valueKey="spend" />);
    expect(shown(container)).toEqual(channels);
  });
});

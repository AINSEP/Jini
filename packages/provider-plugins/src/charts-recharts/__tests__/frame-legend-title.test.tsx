import './dom-setup.js';
/**
 * Owner report 2026-12-14: the bar-chart legend was clipped by the card and the donut legend
 * overflowed under it (the chart was a fixed 300px with the legend added below), and the chart title
 * did not show (its figcaption is visually hidden, so only a screen reader saw it).
 *
 * Layout itself is the browser's; jsdom cannot measure it. These tests pin the structure and the
 * stylesheet rules that make the legend part of the figure's own flow, and `ADS-memory` screenshots
 * of the built harness show the result.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { ChartInstance, ChartSpec } from '@jini-ai/core/contracts/charts';
import { BarChart } from '../bar-chart.js';
import { PieChart } from '../pie-chart.js';
import { mount as providerMount } from '../client/provider.js';

const styles = readFileSync(path.resolve(__dirname, '../client/styles.css'), 'utf8');
const rule = (selector: string): string => {
  const start = styles.indexOf(`${selector} {`);
  expect(start, `no rule for ${selector}`).toBeGreaterThanOrEqual(0);
  return styles.slice(start, styles.indexOf('}', start));
};
const FIGURE = '.jini-chart[data-chart-provider="plugin.recharts"]';

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.id === 'recharts_measurement_span' ? (this.textContent ?? '').length * 7 : 600;
    const height = this.id === 'recharts_measurement_span' ? 14 : 300;
    return { width, height, top: 0, left: 0, bottom: height, right: width, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
});
afterEach(() => { vi.restoreAllMocks(); });

describe('legend stays inside the figure', () => {
  const data = [{ channel: 'LinkedIn', spend: 5 }, { channel: 'Pinterest', spend: 3 }];

  it('draws the plot in its own flexible region and the legend after it, both inside the figure', () => {
    const { container } = render(<BarChart data={data} categoryKey="channel" valueKey="spend" />);
    const figure = container.querySelector('figure')!;
    const plot = figure.querySelector(':scope > .jini-chart-plot');
    const legend = figure.querySelector(':scope > .jini-chart-legend');
    expect(plot).not.toBeNull();
    expect(plot!.querySelector('svg.recharts-surface')).not.toBeNull();
    expect(legend).not.toBeNull();
    expect(plot!.compareDocumentPosition(legend!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('does the same for a donut with a wrapping legend', () => {
    const slices = ['LinkedIn', 'Pinterest', 'Google Ads', 'Facebook', 'Instagram', 'TikTok'].map((name, index) => ({ name, value: 100 * (index + 1) }));
    const { container } = render(<PieChart data={slices} />);
    const figure = container.querySelector('figure')!;
    expect(figure.querySelector(':scope > .jini-chart-plot svg.recharts-surface')).not.toBeNull();
    expect(figure.querySelectorAll(':scope > .jini-chart-legend .jini-chart-legend-item')).toHaveLength(6);
  });

  it('makes the figure a column that fits its card: it takes the parent height and never exceeds it', () => {
    const figure = rule(FIGURE);
    expect(figure).toContain('display: flex;');
    expect(figure).toContain('flex-direction: column;');
    expect(figure).toContain('max-height: 100%;');
    expect(figure).toContain('box-sizing: border-box;');
  });

  it('lets the plot shrink to make room for the legend, but never below a readable height', () => {
    const plot = rule(`${FIGURE} .jini-chart-plot`);
    expect(plot).toMatch(/flex: 1 1 300px;/);
    expect(plot).toMatch(/min-height: \d+px;/);
    expect(plot).toContain('min-width: 0;');
  });

  it('keeps the legend at its natural height, and scrolls it rather than overflowing the card when it is huge', () => {
    const legend = rule(`${FIGURE} .jini-chart-legend`);
    expect(legend).toContain('flex: none;');
    expect(legend).toMatch(/max-height: \d+%;/);
    expect(legend).toContain('overflow-y: auto;');
  });
});

describe('chart title', () => {
  const spec: ChartSpec = { kind: 'bar', categoryKey: 'channel', series: [{ key: 'spend' }], data: [{ channel: 'LinkedIn', spend: 5 }], title: 'Spend by channel', description: 'Last 30 days' };
  const applyTheme = ({ element }: { element: HTMLElement }) => { element.dataset.chartTheme = 'light'; };

  async function caption(input: ChartSpec): Promise<{ figure: HTMLElement; destroy: () => void }> {
    const element = document.createElement('div');
    document.body.append(element);
    let instance!: ChartInstance;
    act(() => { instance = providerMount({ element, spec: input, theme: { mode: 'light' }, applyTheme }); });
    await instance.ready;
    return { figure: element.querySelector('figure')!, destroy: () => { act(() => instance.destroy({})); element.remove(); } };
  }

  it('shows the title the spec supplies, as a visible caption above the plot', async () => {
    const { figure, destroy } = await caption(spec);
    const title = figure.querySelector('figcaption .jini-chart-title');
    expect(title?.textContent).toBe('Spend by channel');
    expect(figure.querySelector('figcaption')).toHaveClass('jini-chart-caption--visible');
    expect(figure.firstElementChild).toBe(figure.querySelector('figcaption'));
    destroy();
  });

  it('keeps the description for screen readers only, and the figure still named by the title', async () => {
    const { figure, destroy } = await caption(spec);
    const description = figure.querySelector('.jini-chart-description');
    expect(description?.textContent).toBe('Last 30 days');
    expect(figure.getAttribute('aria-label')).toBe('Spend by channel');
    expect(figure.getAttribute('aria-describedby')).toBe(description!.id);
    destroy();
  });

  it('keeps the caption hidden when the spec supplies no title (the derived name is not worth the room)', async () => {
    const { title: _omit, ...untitled } = spec;
    const { figure, destroy } = await caption(untitled);
    expect(figure.querySelector('figcaption')).not.toHaveClass('jini-chart-caption--visible');
    expect(figure.getAttribute('aria-label')).toBe('spend by channel');
    destroy();
  });

  it('styles the visible caption as a heading in normal flow while the description stays visually hidden', () => {
    const visible = rule(`${FIGURE} .jini-chart-caption--visible`);
    expect(visible).toContain('position: static;');
    expect(visible).toContain('clip-path: none;');
    expect(visible).toContain('width: auto;');
    expect(visible).toContain('font-weight: 600;');
    const description = rule(`${FIGURE} .jini-chart-description`);
    expect(description).toContain('position: absolute;');
    expect(description).toContain('clip-path: inset(50%);');
  });
});

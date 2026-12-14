import './dom-setup.js';
/** The chart width is an injected hook (owner rule: hooks are props defaulting to the real one). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { Bar, BarChart, YAxis } from 'recharts';
import { CategoryXAxis } from '../axes.js';

const labels = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel'];
const data = labels.map((name) => ({ name, v: 1 }));

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const width = this.id === 'recharts_measurement_span' ? (this.textContent ?? '').length * 5 : 600;
    return { width, height: 14, top: 0, left: 0, bottom: 14, right: width, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
});
afterEach(() => { vi.restoreAllMocks(); });

function axisOf(useChartWidthHook: () => number | undefined): { texts: string[]; fontSize: string | null } {
  const { container } = render(
    <BarChart width={600} height={300} data={data} margin={{ top: 16, right: 12, bottom: 8, left: 0 }}>
      <CategoryXAxis categoryKey="name" labels={labels} title={undefined} valueAxisWidth={40} useChartWidthHook={useChartWidthHook} />
      <YAxis width={40} />
      <Bar dataKey="v" isAnimationActive={false} />
    </BarChart>,
  );
  const ticks = [...container.querySelectorAll('.recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value')];
  return { texts: ticks.map((node) => node.textContent ?? ''), fontSize: ticks[0]?.getAttribute('font-size') ?? null };
}

describe('CategoryXAxis with an injected width hook', () => {
  it('plans the labels from the injected width: a wide chart keeps the full 12px type', () => {
    expect(axisOf(() => 900).fontSize).toBe('12');
  });

  it('plans the labels from the injected width: a narrow chart shrinks the type to fit', () => {
    expect(Number(axisOf(() => 60).fontSize)).toBeLessThan(12);
  });

  it('treats an unknown width (undefined) as zero rather than throwing, and still draws labels', () => {
    expect(axisOf(() => undefined).texts.length).toBeGreaterThan(0);
  });
});

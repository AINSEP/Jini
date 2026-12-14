import './dom-setup.js';
/**
 * Root cause of the reported "Link…" cut-offs: Recharts' `Text` measures a label from its `style`
 * prop only, so a size given as the `fontSize` attribute was drawn at 12px but fitted at the browser
 * default. The fit has to be measured at the size the label is drawn at.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { BarChart } from '../bar-chart.js';

const measured = new Set<string>();

beforeEach(() => {
  measured.clear();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const isSpan = this.id === 'recharts_measurement_span';
    if (isSpan && (this.textContent ?? '').includes('LinkedIn')) measured.add(this.style.fontSize);
    const width = isSpan ? (this.textContent ?? '').length * 5.5 : 600;
    const height = isSpan ? 14 : 300;
    return { width, height, top: 0, left: 0, bottom: height, right: width, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
});
afterEach(() => { vi.restoreAllMocks(); });

const data = [{ channel: 'LinkedIn', spend: 5 }, { channel: 'Pinterest', spend: 3 }];

describe('category labels are measured at the size they are drawn', () => {
  it('bar chart: the fit is measured at 12px, not the browser default', () => {
    render(<BarChart data={data} categoryKey="channel" valueKey="spend" />);
    expect([...measured]).toEqual(['12px']);
  });
});

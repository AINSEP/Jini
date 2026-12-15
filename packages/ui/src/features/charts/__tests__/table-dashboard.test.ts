import { afterEach, describe, expect, it } from 'vitest';
import type { ChartSpec } from '@jini-ai/core/contracts/charts';
import { renderChartTable } from '../table.js';
import { chartSpecSchema } from '../contract.js';
import { expectDashboardTable } from '../../interactive-ui/__tests__/dashboard-table-expectations.js';

const LONG_NAME = 'Spring launch - prospecting - lookalike 3% - EU';
const spec: ChartSpec = {
  kind: 'bar',
  title: 'Spend by campaign',
  categoryKey: 'campaign',
  series: [{ key: 'spend', label: 'Spend' }, { key: 'clicks', label: 'Clicks' }],
  data: [
    { campaign: LONG_NAME, spend: 12840.5, clicks: 48210 },
    { campaign: 'Brand search', spend: 5400, clicks: 1290 },
  ],
  totals: { spend: 18240.5, clicks: 49500 },
};

function renderInto(chart: ChartSpec): HTMLElement {
  const element = document.createElement('div');
  document.body.append(element);
  renderChartTable({ element, spec: chart });
  return element;
}

describe('chart data-table fallback dashboard look', () => {
  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('injects the shared stylesheet next to the element and meets the dashboard contract', () => {
    const element = renderInto(spec);
    expect(document.head.querySelectorAll('style[data-jini-data-table-styles]')).toHaveLength(1);
    const firstRow = element.querySelector('tbody tr')!;
    expectDashboardTable({
      frame: element,
      numericCell: firstRow.children[1],
      textCell: firstRow.children[0],
      totalsCell: element.querySelector('tfoot th')!,
    });
  });

  it('groups typed numbers in the spec locale, lines decimals up, and shows the category label as written', () => {
    const element = renderInto({
      ...spec, categoryKey: 'year', totals: undefined, format: { locale: 'de-DE' },
      series: [{ key: 'spend' }], data: [{ year: 2024, spend: 1234567.25 }, { year: 2025, spend: 990 }],
    });
    expect(Array.from(element.querySelectorAll('tbody tr'), (row) => Array.from(row.children, (cell) => cell.textContent)))
      .toEqual([['2024', '1.234.567,25'], ['2025', '990,00']]);
  });

  it('titles long category labels and draws the totals row bold under the body', () => {
    const element = renderInto(spec);
    expect(element.querySelector('tbody td')).toHaveAttribute('title', LONG_NAME);
    const totals = element.querySelector('tfoot tr')!;
    expect(totals).toHaveClass('jini-ui-data-table-totals');
    expect(Array.from(totals.children, (cell) => [cell.tagName, cell.textContent])).toEqual([
      ['TH', 'Total'], ['TD', '18,240.5'], ['TD', '49,500'],
    ]);
    expect(totals.children[0]).toHaveAttribute('scope', 'row');
  });

  it('accepts totals in the strict chart spec schema and still rejects unknown fields', () => {
    expect(chartSpecSchema.safeParse(spec).success).toBe(true);
    expect(chartSpecSchema.safeParse({ ...spec, totals: { spend: Number.POSITIVE_INFINITY } }).success).toBe(false);
    expect(chartSpecSchema.safeParse({ ...spec, footer: {} }).success).toBe(false);
  });

  it('draws no footer when the spec has no totals', () => {
    expect(renderInto({ ...spec, totals: undefined }).querySelector('tfoot')).toBeNull();
  });

  it('opts out of the totals row with totals: false, keeping the schema valid', () => {
    expect(chartSpecSchema.safeParse({ ...spec, totals: false }).success).toBe(true);
    expect(chartSpecSchema.safeParse({ ...spec, totals: true }).success).toBe(false);
    const element = renderInto({ ...spec, totals: false });
    expect(element.querySelector('tfoot')).toBeNull();
    expect(element.querySelector('tbody')).not.toBeNull();
  });

  it('still draws the totals row by default', () => {
    expect(renderInto(spec).querySelector('tfoot tr')).toHaveClass('jini-ui-data-table-totals');
  });
});

import { afterEach, describe, expect, it } from 'vitest';
import type { ChartSpec } from '@jini-ai/core/contracts/charts';
import { renderChartTable } from '../table.js';
import { chartSpecSchema } from '../contract.js';
import { chartSpecPropsSchema } from '../wire.js';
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
    const firstRow = element.querySelector<HTMLTableRowElement>('tbody tr')!;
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
});

it('validates and presents explicit date, currency and missing-value meanings', () => {
  const chart: ChartSpec = {
    kind: 'bar', categoryKey: 'day', series: [{ key: 'cost' }, { key: 'rate' }],
    data: [{ day: '2026-02-03', cost: -12.5 }],
    totals: { cost: -12.5, rate: 1 },
    format: { locale: 'en-US' },
    columns: {
      day: { meaning: { kind: 'date' } },
      cost: { meaning: { kind: 'currency', code: 'USD' } },
      rate: { meaning: { kind: 'percent', scale: 'whole' }, missing: 'gap' },
    },
  };
  expect(chartSpecPropsSchema.safeParse({ spec: chart }).success).toBe(true);
  expect(chartSpecPropsSchema.safeParse({ spec: {
    ...chart, columns: { cost: { meaning: { kind: 'currency', code: 'dollars' } } },
  } }).success).toBe(false);
  const table = renderInto(chart);
  const row = table.querySelector<HTMLTableRowElement>('tbody tr')!;
  expect(Array.from(row.cells, cell => cell.textContent)).toEqual(['Feb 3, 2026', '-$12.50', '–']);
  expect(Array.from(table.querySelectorAll('tfoot th, tfoot td'), cell => cell.textContent)).toEqual(['Total', '-$12.50', '1%']);
});

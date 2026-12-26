import { it, expect } from 'vitest';
import { pointsFrom } from '../src/slides/chart.js';
import { makeScene } from '../src/slides/react/slide-design.js';

it('plots currency, grouped decimals and percentages from text cells', () => {
  const chart = pointsFrom({ rows: 3, columns: 2, cells: [
    { row: 0, column: 1, value: '$1,234' },
    { row: 1, column: 1, value: '1,234.5' },
    { row: 2, column: 1, value: '12%' },
  ] }, { reference: 'LIB:00000000-0000-4000-8000-000000000001', worksheet: 'Regions', range: 'A1:B3', headers: false });
  expect(chart.points).toEqual([
    { label: 'Row 1', value: 1234 },
    { label: 'Row 2', value: 1234.5 },
    { label: 'Row 3', value: 12 },
  ]);
});

it('refuses a range with more data rows than the host allows', () => {
  const sheet = { rows: 4, columns: 2, cells: [1, 2, 3].map((row) => ({ row, column: 1, value: row })) };
  const source = { reference: 'LIB:00000000-0000-4000-8000-000000000001', worksheet: 'Regions', range: 'A1:B4', headers: true } as const;
  expect(() => pointsFrom(sheet, source, { maxRows: 2 })).toThrow('A slide chart can plot at most 2 rows. The range has 3.');
  expect(pointsFrom(sheet, source, { maxRows: 3 }).points).toHaveLength(3);
});

it.each(['1.234,5', '1,23', 'missing'])('reports the coordinates and text for an invalid chart value %s', (value) => {
  expect(() => pointsFrom({ rows: 4, columns: 5, cells: [{ row: 3, column: 4, value }] },
    { reference: 'LIB:00000000-0000-4000-8000-000000000001', worksheet: 'Regions', range: 'D4:E4', headers: false }))
    .toThrow(`The value on row 4, column 5 must be a number. Found "${value}".`);
});

it.each(['bar', 'line'] as const)('places %s chart values beside their data marks', (chartType) => {
  const context = { measureText: (text: string) => ({ width: text.length * 12 }) } as CanvasRenderingContext2D;
  const points = [{ label: 'Gain', value: 10 }, { label: 'Loss', value: -10 }];
  const scene = makeScene(context, { layout: 'chart', title: 'Totals', notes: '', source: null, chartType },
    'paper', { chart: { series: 'Change', points } });
  const format = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 2 });
  expect(scene.graphics.filter((graphic) => graphic.type === 'text' && graphic.size === 20))
    .toMatchObject([{ line: format.format(10), y: 202 }, { line: format.format(-10), y: 536 }]);
});

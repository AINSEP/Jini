import { expect, it } from 'vitest';
import { columnScale, formatCell, tableView } from '../model.js';

it('shows a layout shift score with its decimals, and whole figures without', () => {
  const shown = (values: number[]) => values.map(value => formatCell({ value, scale: columnScale({ unit: undefined, values }), locale: 'en' }));

  expect(shown([0.05, 0.12, 0.6, 0.004, 0])).toEqual(['0.05', '0.12', '0.60', '0.004', '0']);
  expect(shown([2, 40])).toEqual(['2', '40']);
});
it('shows a figure below zero with the unit and decimals its size calls for', () => {
  const values = [-123_400_000, -2_500_000];
  const scale = columnScale({ unit: 'bytes', values });

  expect(values.map(value => formatCell({ value, scale, locale: 'en' }))).toEqual(['-123', '-2.5']);
  expect(scale.suffix).toBe('MB');
});
it('keeps a count of no failures quiet and sets one above zero apart', () => {
  const view = tableView({ rows: [0, 3], specs: [{ label: 'Failed', unit: 'count', emphasis: 'failures', value: (count: number) => count }],
    translate: key => key, truncated: false });

  expect([view.mark(0, 0), view.mark(1, 0)]).toEqual([{ tone: 'muted' }, { tone: 'problem' }]);
});

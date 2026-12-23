import { expect, it } from 'vitest';
import { columnScale, formatCell } from '../model.js';

it('shows a layout shift score with its decimals, and whole figures without', () => {
  const shown = (values: number[]) => values.map(value => formatCell({ value, scale: columnScale({ unit: undefined, values }), locale: 'en' }));

  expect(shown([0.05, 0.12, 0.6, 0.004, 0])).toEqual(['0.05', '0.12', '0.60', '0.004', '0']);
  expect(shown([2, 40])).toEqual(['2', '40']);
});

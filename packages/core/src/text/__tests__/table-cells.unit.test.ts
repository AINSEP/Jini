import { describe, expect, it } from 'vitest';
import {
  TABLE_CELL_TITLE_MIN_LENGTH, formatTableNumber, isEmptyCellText, isNumericCellText, numericTextColumns, tableCellTitle,
} from '../index.js';

describe('table cell display rules', () => {
  it.each(['1234', '1,234', '$1,234.50', '-3.2%', '(120)', '1.2k', '€900', '4x', '+12', '0.0423', '12 345', '.5', '45 bps'])(
    'reads %s as a written number', (text) => expect(isNumericCellText(text)).toBe(true),
  );

  it.each(['Q3 2025', 'Spring sale', '$', '%', '2025-01-02', '10:30', '#1', '3-4', 'v1.2', ''])(
    'reads %s as text', (text) => expect(isNumericCellText(text)).toBe(false),
  );

  it.each(['', '  ', '-', '—', '–', 'n/a', 'N/A'])('treats %j as an empty cell', (text) => expect(isEmptyCellText(text)).toBe(true));
  it('does not treat a zero as empty', () => expect(isEmptyCellText('0')).toBe(false));

  it('marks a column numeric only when every non-empty cell is a number, ignoring placeholders and ragged rows', () => {
    const rows = [
      ['Spring sale', '$1,200', '3.4%', 'n/a', 'Paused'],
      ['Retargeting', '—', '2.1%', '', '12'],
      ['Brand search', '$880.50'],
    ];
    expect([...numericTextColumns({ rows, columnCount: 6 })]).toEqual([1, 2]);
  });

  it('formats typed numbers with grouping and keeps every fraction digit', () => {
    expect(formatTableNumber({ value: 1234567, locale: 'en-US' })).toBe('1,234,567');
    expect(formatTableNumber({ value: 1234.5, locale: 'en-US' })).toBe('1,234.5');
    expect(formatTableNumber({ value: 0.0423, locale: 'en-US' })).toBe('0.0423');
    expect(formatTableNumber({ value: -98765.4321, locale: 'en-US' })).toBe('-98,765.4321');
    expect(formatTableNumber({ value: 1.5e-7, locale: 'en-US' })).toBe('0.00000015');
    expect(formatTableNumber({ value: 1234.5, locale: 'de-DE' })).toBe('1.234,5');
    expect(formatTableNumber({ value: Number.NaN })).toBe('NaN');
    expect(formatTableNumber({ value: Number.POSITIVE_INFINITY })).toBe('Infinity');
  });

  it('gives a title only to text long enough to be cut off', () => {
    const long = 'x'.repeat(TABLE_CELL_TITLE_MIN_LENGTH);
    expect(tableCellTitle(long)).toBe(long);
    expect(tableCellTitle(long.slice(1))).toBeUndefined();
  });
});

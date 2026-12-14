import { describe, expect, it } from 'vitest';
import { getNumericColumnKeys, numericColumnFractionDigits, sortTableRows, tableCellDisplay, tableTotalsCells, TOTALS_ROW_LABEL } from '../table-data.js';

describe('shared table data', () => {
  it('recognizes finite numeric values and strings but excludes mixed, empty and nonfinite columns', () => {
    const columns = ['amount', 'mixed', 'empty', 'infinite', 'hex', 'bool'].map((key) => ({ key }));
    const rows = [
      { amount: 0, mixed: 2, empty: null, infinite: Infinity, hex: '0xff', bool: true },
      { amount: ' -1.5e2 ', mixed: 'unknown', empty: '', infinite: '1e999' },
      { amount: null },
    ];
    expect([...getNumericColumnKeys({ columns, rows })]).toEqual(['amount']);
    expect([...getNumericColumnKeys({ columns, rows: [] })]).toEqual([]);
  });

  it('preserves equal-value order and keeps every empty value last in both directions', () => {
    const rows = [{ amount: null }, { amount: 2 }, { amount: '' }, { amount: 2 }, {}, { amount: 1 }];
    const numericKeys = new Set(['amount']);
    const ascending = sortTableRows({ rows, numericKeys, sort: { key: 'amount', direction: 'ascending' } });
    const descending = sortTableRows({ rows, numericKeys, sort: { key: 'amount', direction: 'descending' } });
    expect(ascending.map(({ index }) => index)).toEqual([5, 1, 3, 0, 2, 4]);
    expect(descending.map(({ index }) => index)).toEqual([1, 3, 5, 0, 2, 4]);
    expect(ascending[1]!.row).toBe(rows[1]);
    expect(sortTableRows({ rows, numericKeys, sort: null }).map(({ index }) => index)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('groups typed numbers but leaves numeric strings exactly as written', () => {
    expect(tableCellDisplay({ value: 1234567, numeric: true, locale: 'en-US' })).toEqual({ text: '1,234,567' });
    expect(tableCellDisplay({ value: 18240.5, numeric: true, locale: 'en-US' })).toEqual({ text: '18,240.5' });
    expect(tableCellDisplay({ value: 0.0425, numeric: true, locale: 'en-US' })).toEqual({ text: '0.0425' });
    expect(tableCellDisplay({ value: 1234.5, numeric: true, locale: 'de-DE' })).toEqual({ text: '1.234,5' });
    expect(tableCellDisplay({ value: '20123', numeric: true })).toEqual({ text: '20123' });
  });

  it('shows empty, boolean and structured values without losing them', () => {
    expect(tableCellDisplay({ value: null, numeric: false })).toEqual({ text: '', title: undefined });
    expect(tableCellDisplay({ value: undefined, numeric: true })).toEqual({ text: '' });
    expect(tableCellDisplay({ value: false, numeric: false })).toEqual({ text: 'false', title: undefined });
    expect(tableCellDisplay({ value: { a: [1, null] }, numeric: false })).toEqual({ text: '{"a":[1,null]}', title: undefined });
  });

  it('titles long text so a truncated cell still shows its full value, and never titles numbers', () => {
    const name = 'Spring launch - prospecting - lookalike 3% - EU';
    expect(tableCellDisplay({ value: name, numeric: false })).toEqual({ text: name, title: name });
    expect(tableCellDisplay({ value: 'Brand search', numeric: false })).toEqual({ text: 'Brand search', title: undefined });
    expect(tableCellDisplay({ value: 123456789012345.5, numeric: true, locale: 'en-US' })).toEqual({ text: '123,456,789,012,345.5' });
  });

  it('labels the totals row "Total" only when the first column has no value of its own', () => {
    const columns = [{ key: 'campaign' }, { key: 'spend' }, { key: 'channel' }];
    const numericKeys = new Set(['spend']);
    expect(tableTotalsCells({ columns, totals: { spend: 18240 }, numericKeys, locale: 'en-US' })).toEqual([
      { key: 'campaign', numeric: false, text: TOTALS_ROW_LABEL },
      { key: 'spend', numeric: true, text: '18,240' },
      { key: 'channel', numeric: false, text: '', title: undefined },
    ]);
    expect(TOTALS_ROW_LABEL).toBe('Total');
    expect(tableTotalsCells({ columns, totals: { campaign: '', spend: null }, numericKeys })[0]).toEqual({ key: 'campaign', numeric: false, text: 'Total' });
    expect(tableTotalsCells({ columns, totals: { campaign: 'All campaigns' }, numericKeys })[0]).toEqual({ key: 'campaign', numeric: false, text: 'All campaigns', title: undefined });
  });

  it('pads each numeric column to its most written fraction digits, counting totals and skipping text columns', () => {
    const columns = ['campaign', 'spend', 'clicks', 'rate'].map((key) => ({ key }));
    const rows = [{ campaign: 'A', spend: 12400, clicks: 10, rate: 0.0423 }, { campaign: 'B', spend: 8120.5, clicks: 3, rate: 1 }];
    const numericKeys = getNumericColumnKeys({ columns, rows });
    expect([...numericColumnFractionDigits({ columns, rows, numericKeys })]).toEqual([['spend', 1], ['clicks', 0], ['rate', 2]]);
    expect(numericColumnFractionDigits({ columns, rows, numericKeys, totals: { spend: 20520.25 } }).get('spend')).toBe(2);
    expect(tableCellDisplay({ value: 12400, numeric: true, locale: 'en-US', fractionDigits: 2 })).toEqual({ text: '12,400.00' });
  });
});

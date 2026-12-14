import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { DataTable } from '../../providers/native/data-table.js';
import { expectDashboardTable } from '../dashboard-table-expectations.js';

const LONG_NAME = 'Spring launch - prospecting - lookalike 3% - EU';
const columns = [
  { key: 'campaign', label: 'Campaign' },
  { key: 'id', label: 'ID' },
  { key: 'spend', label: 'Spend' },
  { key: 'clicks', label: 'Clicks' },
  { key: 'ctr', label: 'CTR' },
];
const rows = [
  { campaign: LONG_NAME, id: '20123', spend: 12840.5, clicks: 48210, ctr: 0.0312 },
  { campaign: 'Brand search', id: '20124', spend: 5400, clicks: 1290, ctr: 0.0871 },
];

describe('native DataTable dashboard look', () => {
  afterEach(() => {
    document.head.replaceChildren();
  });

  it('injects the shared stylesheet itself and meets the dashboard contract with no host CSS', () => {
    const { container } = render(<DataTable columns={columns} rows={rows} totals={{ spend: 18240.5, clicks: 49500 }} />);
    expect(document.head.querySelectorAll('style[data-jini-data-table-styles]')).toHaveLength(1);
    const frame = container.firstElementChild!;
    const firstRow = screen.getAllByRole('row')[1]!;
    expectDashboardTable({
      frame,
      numericCell: within(firstRow).getByText('12,840.5'),
      textCell: within(firstRow).getByText(LONG_NAME).closest('td')!,
      totalsCell: screen.getByRole('rowheader', { name: 'Total' }),
    });
  });

  it('groups typed numbers with thousands separators and keeps numeric strings such as IDs as written', () => {
    render(<DataTable columns={columns} rows={rows} />);
    const cells = within(screen.getAllByRole('row')[1]!).getAllByRole('cell');
    expect(cells.map((cell) => cell.textContent)).toEqual([LONG_NAME, '20123', '12,840.5', '48,210', '0.0312']);
    expect(cells.map((cell) => cell.getAttribute('data-numeric'))).toEqual(['false', 'true', 'true', 'true', 'true']);
  });

  it('puts the full value in title only on long text cells, never on short text or numbers', () => {
    render(<DataTable columns={columns} rows={rows} />);
    expect(screen.getByText(LONG_NAME).closest('td')).toHaveAttribute('title', LONG_NAME);
    expect(screen.getByText('Brand search').closest('td')).not.toHaveAttribute('title');
    expect(screen.getByText('12,840.5')).not.toHaveAttribute('title');
  });

  it('draws the optional totals row in a tfoot, formatted like the body and labelled "Total"', () => {
    render(<DataTable columns={columns} rows={rows} totals={{ spend: 18240.5, clicks: 49500, ctr: 0.0331 }} />);
    const totals = screen.getAllByRole('row').at(-1)!;
    expect(totals).toHaveClass('jini-ui-data-table-totals');
    expect(totals.parentElement!.tagName).toBe('TFOOT');
    expect([...totals.children].map((cell) => cell.textContent)).toEqual(['Total', '', '18,240.5', '49,500', '0.0331']);
    expect(within(totals).getByRole('rowheader')).toHaveAttribute('scope', 'row');
  });

  it('lines decimals up down each numeric column, totals included, without rounding any value', () => {
    render(<DataTable columns={columns} rows={rows} totals={{ spend: 18240, clicks: 49500, ctr: 0.0331 }} />);
    const column = (index: number) => screen.getAllByRole('row').slice(1).map((row) => row.children[index]!.textContent);
    expect(column(2)).toEqual(['12,840.5', '5,400.0', '18,240.0']);
    expect(column(3)).toEqual(['48,210', '1,290', '49,500']);
    expect(column(4)).toEqual(['0.0312', '0.0871', '0.0331']);
  });

  it('renders no footer at all when totals is absent, so existing payloads look the same', () => {
    const { container } = render(<DataTable columns={columns} rows={rows} />);
    expect(container.querySelector('tfoot')).toBeNull();
  });

  it('calls the injected styles hook and hands its ref the frame, in place of the real hook', () => {
    const fakeRef = vi.fn();
    const { container } = render(
      <DataTable columns={columns} rows={rows} useDataTableStylesRefHook={() => fakeRef} />,
    );
    expect(fakeRef).toHaveBeenCalledWith(container.firstElementChild);
    expect(document.head.querySelectorAll('style[data-jini-data-table-styles]')).toHaveLength(0);
  });
});

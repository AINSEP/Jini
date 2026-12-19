import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DataTable } from '../data-table.js';
import { expectDashboardTable } from '../../../__tests__/dashboard-table-expectations.js';

const LONG_NAME = 'Spring launch - prospecting - lookalike 3% - EU';
const columns = [
  { key: 'campaign', label: 'Campaign' },
  { key: 'spend', label: 'Spend' },
  { key: 'clicks', label: 'Clicks' },
];
const rows = [
  { campaign: LONG_NAME, spend: 12840.5, clicks: 48210 },
  { campaign: 'Brand search', spend: 5400, clicks: 1290 },
  { campaign: 'Retargeting - cart', spend: 1999, clicks: 210 },
];
const totals = { spend: 20239.5, clicks: 49710 };

describe('shadcn DataTable dashboard look', () => {
  afterEach(() => {
    document.head.replaceChildren();
  });

  it('injects the shared stylesheet itself and meets the dashboard contract over the shadcn primitives', () => {
    const { container } = render(<DataTable columns={columns} rows={rows} totals={totals} />);
    expect(document.head.querySelectorAll('style[data-jini-data-table-styles]')).toHaveLength(1);
    const firstRow = screen.getAllByRole('row')[1]!;
    expectDashboardTable({
      frame: container.firstElementChild!,
      numericCell: within(firstRow).getByText('12,840.5'),
      textCell: within(firstRow).getByText(LONG_NAME).closest('td')!,
      totalsCell: screen.getByRole('rowheader', { name: 'Total' }),
    });
  });

  it('formats typed numbers and titles long text cells', () => {
    render(<DataTable columns={columns} rows={rows} />);
    expect(within(screen.getAllByRole('row')[1]!).getAllByRole('cell').map((cell) => cell.textContent))
      .toEqual([LONG_NAME, '12,840.5', '48,210']);
    expect(screen.getByText(LONG_NAME).closest('td')).toHaveAttribute('title', LONG_NAME);
    expect(screen.getByText('Brand search').closest('td')).not.toHaveAttribute('title');
  });

  it('keeps the totals row pinned under the body while sorting and paging reorder the rows above it', async () => {
    render(<DataTable columns={columns} rows={rows} totals={totals} pageSize={2} />);
    const totalsRow = () => screen.getAllByRole('row').at(-1)!;
    expect([...totalsRow().children].map((cell) => cell.textContent)).toEqual(['Total', '20,239.5', '49,710']);
    await userEvent.click(screen.getByRole('button', { name: /Spend/ }));
    expect(totalsRow()).toHaveClass('jini-ui-data-table-totals');
    expect(screen.getAllByRole('row')).toHaveLength(4);
    await userEvent.click(screen.getByRole('button', { name: /next/i }));
    expect([...totalsRow().children].map((cell) => cell.textContent)).toEqual(['Total', '20,239.5', '49,710']);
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

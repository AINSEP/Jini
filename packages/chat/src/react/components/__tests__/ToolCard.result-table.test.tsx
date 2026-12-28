import { fireEvent, render, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ToolCard } from '../ToolCard.js';

function expandResult(content: string) {
  const view = render(
    <ToolCard use={{ kind: 'tool_use', id: 'call', name: 'list_records', input: {} }}
      result={{ kind: 'tool_result', toolUseId: 'call', content, isError: false }} runStreaming={false} runSucceeded />,
  );
  const panel = view.container.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')!;
  fireEvent.click(panel);
  return within(view.container);
}

describe('tool result table', () => {
  it('shows the shared columns and exports every row as spreadsheet-safe CSV', async () => {
    const createObjectURL = vi.fn<(blob: Blob | MediaSource) => string>(() => 'blob:table');
    const revokeObjectURL = vi.fn();
    const NativeURL = URL;
    vi.stubGlobal('URL', class extends NativeURL {
      static override createObjectURL = createObjectURL;
      static override revokeObjectURL = revokeObjectURL;
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toBe('tool-result.csv');
    });
    try {
      const rows = [{ Label: '=1+1', Count: -2 }, ...Array.from({ length: 50 }, (_, i) => ({ Label: `Row ${i}` }))];
      const view = expandResult(JSON.stringify(rows));
      const table = within(view.getByRole('table'));
      expect(table.getAllByRole('columnheader').map((column) => column.textContent)).toEqual(['Label', 'Count']);
      expect(table.getAllByRole('row')).toHaveLength(51);
      fireEvent.click(view.getByRole('button', { name: 'Download CSV' }));
      expect(click).toHaveBeenCalledOnce();
      const reader = new FileReader();
      const csv = await new Promise((resolve, reject) => {
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        const blob = createObjectURL.mock.calls[0]![0];
        expect(blob).toBeInstanceOf(Blob);
        reader.readAsText(blob as Blob);
      });
      expect(csv).toBe(['"Label","Count"', '"\'=1+1","-2"', ...Array.from({ length: 50 }, (_, i) => `"Row ${i}",""`), ''].join('\r\n'));
      await vi.waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith('blob:table'), { timeout: 3000 });
    } finally {
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('renders query envelopes and labels a paginated download', () => {
    const view = expandResult(JSON.stringify({ rows: [{ Count: 7 }], truncated: true, nextOffset: 1 }));
    expect(within(view.getByRole('table')).getByRole('cell').textContent).toBe('7');
    expect(view.getByRole('button', { name: 'Download returned rows as CSV' })).toBeTruthy();
    expect(view.getByText('Result details')).toBeTruthy();
  });

  it('preserves the position of values under repeated worksheet column labels', () => {
    const view = expandResult(JSON.stringify({ columns: ['Value', 'Value'], rows: [[true, 0], [null, 'second']], truncated: false }));
    const table = within(view.getByRole('table'));
    expect(table.getAllByRole('columnheader').map((column) => column.textContent)).toEqual(['Value', 'Value']);
    expect(table.getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['true', '0', '', 'second']);
  });

  it('keeps the table when a cell makes the readable form differ from JSON', () => {
    const view = expandResult(JSON.stringify({ rows: [{ Note: 'say "hi"\nthen go' }], truncated: false }));
    expect(within(view.getByRole('table')).getByRole('cell').textContent).toBe('say "hi"\nthen go');
    expect(view.getByText('Result details').parentElement?.querySelector('pre')?.textContent).toBe('rows:\n  -\n    Note:\n      say "hi"\n      then go\ntruncated: false');
  });

  it('links explicit host file references and ignores other targets', () => {
    const view = expandResult(JSON.stringify({ files: [
      { name: 'Report.pdf', url: '/downloads/report.pdf' },
      { name: 'External.pdf', url: '//example.test/report.pdf' },
      { name: 'External.docx', url: '/\\example.test/report.docx' },
    ] }));
    const link = view.getByRole('link', { name: 'Report.pdf' });
    expect(link.getAttribute('href')).toBe('/downloads/report.pdf');
    expect(link.getAttribute('download')).toBe('Report.pdf');
    expect(view.getAllByRole('link')).toHaveLength(1);
  });

  it('links published document files using their existing export metadata', () => {
    const view = expandResult(JSON.stringify({ revision: 2, files: [
      { libraryId: 'file-id', reference: 'LIB:file-id', name: 'Draft.docx', path: '/downloads/draft.docx' },
      { name: 'Local.pdf', path: '/private/local.pdf' },
    ] }));
    const link = view.getByRole('link', { name: 'Draft.docx' });
    expect(link.getAttribute('href')).toBe('/downloads/draft.docx');
    expect(link.getAttribute('download')).toBe('Draft.docx');
    expect(view.getAllByRole('link')).toHaveLength(1);
  });

  it('links a single published export', () => {
    const view = expandResult(JSON.stringify({
      libraryId: 'file-id', reference: 'LIB:file-id', name: 'Deck.pdf', path: '/downloads/deck.pdf', revision: 3,
    }));
    expect(view.getByRole('link', { name: 'Deck.pdf' }).getAttribute('href')).toBe('/downloads/deck.pdf');
  });

  it('keeps nested output readable as JSON', () => {
    const view = expandResult('[{"nested":{"value":1}}]');
    expect(view.queryByRole('table')).toBeNull();
    expect(view.getByText(/"value": 1/u)).toBeTruthy();
  });
});

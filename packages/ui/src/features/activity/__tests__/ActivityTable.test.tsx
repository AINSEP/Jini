import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { FetchQueryProvider } from '../../panel-kit/fetch-query/index.js';
import { ActivityTable } from '../ActivityTable.js';
import { createToolGapActivityReader, type ActivityReader } from '../read.js';

it('uses the scoped audit reader and displays names without exposing identifiers', async () => {
  const list = vi.fn().mockResolvedValue([{
    id: 'event-1', at: '2025-02-01T12:00:00.000Z', type: 'native_tool_used',
    toolUsed: 'tool-1', summary: 'Audit detail', chatId: 'chat-1',
  }]);
  const read = createToolGapActivityReader({
    reader: { list }, workspaceId: 'workspace-1', principalId: 'person-1', limit: 35,
  });
  const resolveName = vi.fn(({ kind }) => kind === 'person' ? 'Workspace member' : 'Document reader');
  render(<FetchQueryProvider><ActivityTable read={read} resolveName={resolveName} /></FetchQueryProvider>);
  const table = await screen.findByRole('table', { name: 'Activity' });
  expect(within(table).getByRole('cell', { name: 'Workspace member' })).toBeInTheDocument();
  expect(within(table).getByRole('cell', { name: 'Document reader' })).toBeInTheDocument();
  expect(table).not.toHaveTextContent(/person-1|tool-1|chat-1|Audit detail/);
  expect(resolveName).toHaveBeenCalledWith({ kind: 'person', id: 'person-1' });
  expect(resolveName).toHaveBeenCalledWith({ kind: 'tool', id: 'tool-1' });
  expect(list).toHaveBeenCalledWith({ workspaceId: 'workspace-1', principalId: 'person-1' }, { limit: 35 });
});

it('shows a translated-safe failure, retries, and labels unresolved events without raw identifiers', async () => {
  const read = vi.fn<ActivityReader>()
    .mockRejectedValueOnce(new Error('Internal reader details'))
    .mockResolvedValueOnce([{ attemptId: 'event-1', at: '', principalId: 'person-1', toolId: 'tool-1', phase: 'failed' }])
    .mockResolvedValueOnce([]);
  render(<FetchQueryProvider><ActivityTable read={read} resolveName={() => undefined} /></FetchQueryProvider>);
  expect(await screen.findByRole('alert')).toHaveTextContent('Activity could not be loaded.');
  expect(screen.queryByText('Internal reader details')).toBeNull();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Refresh' }));
  const table = await screen.findByRole('table');
  expect(table).toHaveTextContent(/Unknown time.*Unknown person.*Unknown tool.*Failed/);
  expect(table).not.toHaveTextContent(/person-1|tool-1/);
  await user.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(await screen.findByText('No activity recorded.')).toBeInTheDocument();
});

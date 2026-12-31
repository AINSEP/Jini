import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { MessageRow } from '../MessageRow.js';
import { RunFileActionsContext } from '../run-file-links.js';

it('opens only the recorded file for the assistant reply, only when clicked', () => {
  const open = vi.fn();
  const other = vi.fn();
  const files = new Map([['report', open]]);
  const actions = new Map([['run', files], ['other', new Map([['report', other], ['private', other]])]]);
  const content = '[Report](#run-file/report) [Different](#run-file/private) [Path](#run-file/../report) [Encoded](#run-file/%72eport)';
  const row = (runId: string, role: 'assistant' | 'user' = 'assistant') =>
    <RunFileActionsContext.Provider value={actions}>
      <MessageRow message={{ role, runId, id: 'reply', content }} />
    </RunFileActionsContext.Provider>;
  const view = render(row('run'));
  expect(open).not.toHaveBeenCalled();
  for (const link of screen.getAllByRole('link')) fireEvent.click(link);
  expect(open.mock.calls).toEqual([[]]);
  expect(other).not.toHaveBeenCalled();
  files.clear();
  fireEvent.click(screen.getByRole('link', { name: 'Report' }));
  expect(open).toHaveBeenCalledTimes(1);
  view.rerender(row('unknown'));
  fireEvent.click(screen.getByRole('link', { name: 'Report' }));
  view.rerender(row('other', 'user'));
  for (const link of screen.queryAllByRole('link')) fireEvent.click(link);
  expect(other).not.toHaveBeenCalled();
});

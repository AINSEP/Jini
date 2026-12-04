import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { PreviewModalShell } from '../components/PreviewModalShell.js';

it('shows the preview incident reference and retries the failed view once', async () => {
  const onView = vi.fn();
  render(<PreviewModalShell title="Template" views={[{
    id: 'desktop', label: 'Desktop', error: 'private preview canary', errorId: 'ERR-0000-0000-0000-0053',
  }]} onView={onView} onClose={vi.fn()} />);
  onView.mockClear();
  const alert = screen.getByRole('alert');
  expect(alert).toHaveTextContent('This preview could not be loaded.');
  expect(alert).toHaveTextContent('ERR-0000-0000-0000-0053');
  expect(alert).not.toHaveTextContent('private preview canary');
  await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
  expect(onView.mock.calls).toEqual([['desktop']]);
});

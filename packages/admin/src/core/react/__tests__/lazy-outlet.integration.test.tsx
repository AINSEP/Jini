import { Suspense, useState } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { defineAdminModule } from '@jini-ai/core/contracts/admin-module';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { expect, it, vi } from 'vitest';
import { KitErrorBoundary } from '@jini-ai/ui';
import { createReactRootErrorHandlers } from '../../../browser/react-root-errors.js';
import { AdminRecoveryBoundary, AdminRecoveryProvider, bindReact } from '../bind-react.js';

it('keeps navigation and sibling tabs usable while Retry imports the failed tab again', async () => {
  const { reporter, reports } = createRecordingReporter({
    ids: ['ERR-0000-0000-0000-0043'], iso: '2026-01-01T00:00:00Z',
  });
  const module = defineAdminModule({
    id: 'library', requires: {}, pages: { items: { path: '/items', label: 'Items', tabs: {
      media: { label: 'Media' }, audit: { label: 'Audit' },
    } } },
  });
  const load = vi.fn().mockRejectedValueOnce(new Error('private chunk URL'))
    .mockResolvedValueOnce({ default: () => <p>Media loaded</p> });
  const { pages } = bindReact({ module, views: { items: {
    page: async () => ({ default: () => null }),
    tabs: { media: load, audit: async () => ({ default: () => <button>Open audit log</button> }) },
  } } }, { reporter });
  render(<AdminRecoveryProvider boundary={KitErrorBoundary}>
    <nav><a href="#home">Home</a></nav>
    <Suspense fallback="Loading media"><pages.items.tabs.media params={{}} /></Suspense>
    <Suspense fallback="Loading audit"><pages.items.tabs.audit params={{}} /></Suspense>
  </AdminRecoveryProvider>, { onCaughtError: () => undefined });
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('The Media tab could not open.');
  expect(alert).toHaveTextContent('ERR-0000-0000-0000-0043');
  expect(alert).not.toHaveTextContent('private chunk URL');
  expect(screen.getByRole('link', { name: 'Home' })).toBeVisible();
  expect(await screen.findByRole('button', { name: 'Open audit log' })).toBeEnabled();
  await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Media loaded')).toBeVisible();
  expect(load).toHaveBeenCalledTimes(2);
  expect(reports.map(report => report.context.incidentId)).toEqual(['ERR-0000-0000-0000-0043']);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('gives the default admin boundary sole ownership and resets after a host retry', async () => {
  const record = vi.fn(() => ({ errorId: 'ERR-0000-0000-0000-0043' }));
  const report = vi.fn();
  const reportError = vi.fn();
  const incident = { reporter: { record }, step: 'Open admin tab', operation: 'admin.outlet.render' };
  function Tab({ broken }: { broken: boolean }) {
    if (broken) throw new Error('private failure');
    return <p>Media loaded</p>;
  }
  function Harness() {
    const [broken, setBroken] = useState(true);
    return <AdminRecoveryBoundary title="The Media tab could not open." incident={incident} onRetry={() => setBroken(false)}>
      <Tab broken={broken} />
    </AdminRecoveryBoundary>;
  }
  const { onCaughtError } = createReactRootErrorHandlers({ report, telemetry: { reportError } });
  render(<Harness />, { onCaughtError });
  const alert = screen.getByRole('alert');
  expect(alert).toHaveTextContent('Error reference: ERR-0000-0000-0000-0043');
  expect(record).toHaveBeenCalledOnce();
  expect(report).not.toHaveBeenCalled();
  expect(reportError).not.toHaveBeenCalled();
  await userEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
  expect(screen.getByText('Media loaded')).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
});

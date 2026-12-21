import { Suspense, useState, type ReactNode } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { defineAdminModule } from '@jini-ai/core/contracts/admin-module';
import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { afterEach, expect, it, vi } from 'vitest';
import { KitErrorBoundary } from '@jini-ai/ui';
import { createReactRootErrorHandlers } from '../../../browser/react-root-errors.js';
import { AdminRecoveryBoundary, AdminRecoveryProvider, bindReact } from '../bind-react.js';

import * as chunkRecovery from '@jini-ai/core/stale-chunk';

vi.mock('@jini-ai/core/stale-chunk', async importOriginal => ({
  ...await importOriginal<typeof import('@jini-ai/core/stale-chunk')>(),
  tryReloadStaleChunk: vi.fn(),
  reloadCurrentTab: vi.fn(),
}));

afterEach(() => {
  sessionStorage.clear();
  vi.resetAllMocks();
});

function HostBoundary({ children }: { children: ReactNode }): ReactNode {
  return children;
}

function renderFailedTab(error: Error, boundaryKind: 'default' | 'kit' | 'host') {
  const module = defineAdminModule({
    id: 'library', requires: {}, pages: { items: { path: '/items', label: 'Items', tabs: { all: { label: 'All' } } } },
  });
  const load = vi.fn().mockRejectedValue(error);
  const { pages } = bindReact({ module, views: { items: { page: async () => ({ default: () => null }), tabs: { all: load } } } });
  const boundaries = { default: undefined, kit: KitErrorBoundary, host: HostBoundary };
  return render(<AdminRecoveryProvider appName="Sample Workspace" boundary={boundaries[boundaryKind]}>
    <Suspense fallback="Loading"><pages.items.tabs.all params={{}} /></Suspense>
  </AdminRecoveryProvider>, { onCaughtError: () => undefined });
}

it.each(['default', 'kit', 'host'] as const)('reloads only once across fresh lazy boundaries (%s)', async boundary => {
  const reload = vi.fn();
  const guard = vi.mocked(chunkRecovery.tryReloadStaleChunk);
  const actual = await vi.importActual<typeof chunkRecovery>('@jini-ai/core/stale-chunk');
  guard.mockImplementation(() => actual.tryReloadStaleChunk({
    location: { href: location.href, reload }, sessionStorage,
  }));
  vi.mocked(chunkRecovery.reloadCurrentTab).mockImplementation(reload);
  const error = new TypeError('Failed to fetch dynamically imported module: /stale.js');
  const first = renderFailedTab(error, boundary);
  await screen.findByRole('button', { name: 'Reload' });
  expect(reload).toHaveBeenCalledTimes(1);
  expect(guard).toHaveBeenCalledWith(window);
  first.unmount();

  renderFailedTab(error, boundary);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('Sample Workspace was updated');
  expect(alert).toHaveTextContent('This tab is running an older version. Reload to get the new one.');
  expect(reload).toHaveBeenCalledTimes(1);
  expect(within(alert).getAllByRole('button')).toEqual([within(alert).getByRole('button', { name: 'Reload' })]);
  await userEvent.click(within(alert).getByRole('button', { name: 'Reload' }));
  expect(reload).toHaveBeenCalledTimes(2);
});

it.each(['default', 'kit', 'host'] as const)('shows actionable text for a non-chunk import error (%s)', async boundary => {
  renderFailedTab(new Error('Editor configuration is missing'), boundary);
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveTextContent('The All tab could not open.');
  expect(alert).toHaveTextContent('Editor configuration is missing');
  expect(alert).toHaveTextContent('If the problem continues, report the error below.');
  expect(alert).toHaveAttribute('data-jini-part', 'admin.tab-load-failure');
  expect(alert).toHaveStyle({ display: 'grid', alignContent: 'center', justifyItems: 'center', textAlign: 'center' });
  expect(alert.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  expect(alert.querySelector('small')).toHaveTextContent('Editor configuration is missing');
  expect(within(alert).getAllByRole('button')).toEqual([within(alert).getByRole('button', { name: 'Retry' })]);
  expect(within(alert).getByRole('button', { name: 'Retry' })).toBeEnabled();
});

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
  await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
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

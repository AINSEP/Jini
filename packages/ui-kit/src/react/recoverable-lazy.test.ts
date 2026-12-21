import { createElement, Suspense } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import * as recovery from '@jini-ai/core/stale-chunk';
import { recoverableLazy } from './recoverable-lazy.js';

vi.mock('@jini-ai/core/stale-chunk', async importOriginal => ({
  ...await importOriginal<typeof import('@jini-ai/core/stale-chunk')>(),
  tryReloadStaleChunk: vi.fn(),
  reloadCurrentTab: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it('resets the lazy loader after an ordinary import failure', async () => {
  const load = vi.fn<() => Promise<{ default: () => string }>>()
    .mockRejectedValueOnce(new Error('Missing view configuration'))
    .mockResolvedValueOnce({ default: () => 'View loaded' });
  const View = recoverableLazy(load, 'The view could not open.');
  render(createElement(Suspense, { fallback: 'Loading' }, createElement(View)));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('Missing view configuration');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect((await screen.findByText('View loaded')).textContent).toBe('View loaded');
  expect(load).toHaveBeenCalledTimes(2);
  expect(recovery.tryReloadStaleChunk).not.toHaveBeenCalled();
});

it('offers manual reload after the guard denies another automatic reload', async () => {
  vi.mocked(recovery.tryReloadStaleChunk).mockReturnValue(false);
  const reload = vi.mocked(recovery.reloadCurrentTab).mockImplementation(() => {});
  const View = recoverableLazy(async () => { throw new Error('Loading chunk 14 failed.'); }, 'The view could not open.');
  render(createElement(Suspense, { fallback: 'Loading' }, createElement(View)));
  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('This app was updated');
  expect(alert.textContent).toContain('This tab is running an older version.');
  expect(recovery.tryReloadStaleChunk).toHaveBeenCalledExactlyOnceWith(window);
  expect(reload).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
  expect(reload).toHaveBeenCalledTimes(1);
});

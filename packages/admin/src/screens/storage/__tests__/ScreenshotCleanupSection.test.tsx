// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { renderWithAdminKit } from '../../../react/__tests__/render-with-admin-kit.js';
import { fakeAdminKit } from '../../../react/testing-kit.js';
import { ScreenshotCleanupSection } from '../ScreenshotCleanupSection.js';
import type { ScreenshotCleanupState } from '../hooks/use-screenshot-cleanup.hooks.js';

afterEach(cleanup);
const heading = 'Delete screenshots older than 90 days';
const preview = { previewToken: 'grant', deadline: 200, count: 1, bytes: 2048, items: ['old/screenshot.png'] };

function mount(state: ScreenshotCleanupState) {
  const actions = { preview: vi.fn(), confirm: vi.fn() };
  renderWithAdminKit(<ScreenshotCleanupSection client={{ preview: vi.fn(), apply: vi.fn() }} reportErrors={() => 'Try again'} now={() => 100 * 86400000} locale="en"
    useScreenshotCleanupHook={() => ({ state, ...actions })} Button="button" screenshotAgeDays={90} screenshotsAnchor="screenshots" screenshotHeading={heading} t={({ key }) => key} />,
    { kit: fakeAdminKit({ components: { InfoTip: ({ label, triggerLabel }) => <button type="button" title={label} aria-label={triggerLabel}>ⓘ</button> } }) });
  return actions;
}

it('groups the retention setting, tooltip and compact preview action', async () => {
  const actions = mount({ status: 'idle' });
  const card = screen.getByRole('region', { name: heading });
  expect(card).toHaveClass('jini-card');
  expect(within(card).getByRole('button', { name: heading })).toHaveAttribute('title', 'Preview screenshots before deleting them. Newer screenshots are kept.');
  const button = within(card).getByRole('button', { name: 'Show what would be deleted' });
  expect(button).toHaveClass('jini-btn-secondary');
  expect(button.parentElement).toHaveClass('jini-page-actions');
  expect(button.closest('.jini-card-head')).toContainElement(within(card).getByRole('heading', { name: heading }));
  await userEvent.click(button);
  expect(actions.preview).toHaveBeenCalledExactlyOnceWith({ before: 10 * 86400000 });
  expect(actions.confirm).not.toHaveBeenCalled();
});

it('keeps the preview list and size visible before the destructive action', async () => {
  const actions = mount({ status: 'shown', preview });
  expect(screen.getByText('1 · 2 kB').closest('p')).toHaveClass('jini-field-hint');
  expect(screen.getByText('old/screenshot.png').closest('ul')).toHaveClass('jini-settings-row-list');
  const button = screen.getByRole('button', { name: 'Delete these screenshots' });
  expect(button).toHaveClass('jini-btn-danger');
  await userEvent.click(button);
  expect(actions.confirm).toHaveBeenCalledTimes(1);
});

it.each(['previewing', 'deleting'] as const)('styles %s and prevents repeat actions while pending', status => {
  mount(status === 'deleting' ? { status, preview } : { status });
  expect(screen.getByRole('status')).toHaveTextContent(status === 'deleting' ? 'Deleting…' : 'Checking…');
  expect(screen.getByRole('status')).toHaveClass('jini-notice');
  expect(screen.queryByRole('button', { name: 'Show what would be deleted' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Delete these screenshots' })).toBeNull();
});

it('styles an empty preview and keeps long paths intact with wrapping opportunities', () => {
  const empty = mount({ status: 'shown', preview: { ...preview, count: 0, bytes: 0, items: [] } });
  expect(screen.getByText('No files in this category.')).toHaveClass('jini-field-hint');
  expect(empty.confirm).not.toHaveBeenCalled();
  cleanup();
  const path = 'screenshots/' + 'x'.repeat(100) + '.png';
  mount({ status: 'shown', preview: { ...preview, items: [path] } });
  const item = screen.getByRole('listitem');
  expect(item.textContent).toBe(path);
  expect(item.querySelectorAll('wbr').length).toBeGreaterThan(1);
});

it('styles a failure and retains the retry action', () => {
  mount({ status: 'error', message: 'Disk unavailable' });
  expect(screen.getByRole('alert')).toHaveTextContent('Disk unavailable');
  expect(screen.getByRole('alert')).toHaveClass('jini-notice-error');
  expect(screen.getByRole('button', { name: 'Show what would be deleted' })).toBeEnabled();
});

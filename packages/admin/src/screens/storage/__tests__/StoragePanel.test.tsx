// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { type ReactElement, useState } from 'react';
import { cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { renderWithAdminKit } from '../../../react/__tests__/render-with-admin-kit.js';
import { fakeAdminKit } from '../../../react/testing-kit.js';
import { storageT } from '../storage-i18n.js';
import { StoragePanel, type StoragePanelProps } from '../StoragePanel.js';

function render(ui: ReactElement) {
  return renderWithAdminKit(ui, { kit: fakeAdminKit({ components: { InfoTip: ({ label, triggerLabel }) => <button type="button" aria-label={triggerLabel} title={label}>ⓘ</button> } }) });
}
afterEach(cleanup);

const copy = { automatic: 'Cleaned automatically', yours: 'Yours', shown: 'Shown only', dryRun: 'Preview cleanup', confirm: 'Confirm as owner', clean: 'Clean now', lastAutomaticPass: 'Last automatic pass', freed: 'Freed', failures: 'Failures' };
it('three class labels', () => {
  render(<StoragePanel useStorage={() => ({ phase: 'load', classes: { automatic: [], yours: [], shown: [] }, outcomes: [], canConfirm: false, dryRun: vi.fn(), confirm: vi.fn(), cleanup: vi.fn() })} kit={{ Button: 'button' }} copy={copy} links={[]} />);
  expect(screen.getByRole('heading', { name: 'Cleaned automatically' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Yours' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Shown only' })).toBeTruthy();
});
it('styles each class section as a host card, not a bare UA-default heading', () => {
  render(<StoragePanel useStorage={() => ({ phase: 'load', classes: { automatic: [], yours: [], shown: [] }, outcomes: [], canConfirm: false, dryRun: vi.fn(), confirm: vi.fn(), cleanup: vi.fn() })} kit={{ Button: 'button' }} copy={copy} links={[]} />);
  for (const name of ['Cleaned automatically', 'Yours', 'Shown only']) {
    const heading = screen.getAllByRole('heading', { name }).at(-1)!;
    expect(heading.className).toBe('jini-card-title');
    expect(heading.closest('section')?.className).toBe('jini-card');
    expect(heading.parentElement).toHaveClass('jini-card-head');
  }
});
it('dry-run list first', async () => {
  const calls: string[] = [];
  const useStorage = () => {
    const [phase, setPhase] = useState<'ready' | 'outcomes' | 'confirm' | 'done'>('ready');
    return { phase, classes: { automatic: [], yours: [], shown: [] }, outcomes: phase === 'ready' ? [] : [{ id: 'cache', label: 'Cache preview', outcome: '12 bytes' }], canConfirm: true,
      dryRun: () => { calls.push('dry'); setPhase('outcomes'); }, confirm: () => { calls.push('confirm'); setPhase('confirm'); }, cleanup: () => { calls.push('live'); setPhase('done'); } };
  };
  render(<StoragePanel useStorage={useStorage} kit={{ Button: 'button' }} copy={copy} links={[]} />);
  expect(screen.queryByRole('button', { name: 'Clean now' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Preview cleanup' }));
  expect(calls).toEqual(['dry']);
  expect(screen.getByText('Cache preview: 12 bytes')).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Confirm as owner' }));
  expect(calls).toEqual(['dry', 'confirm']);
  await userEvent.click(screen.getByRole('button', { name: 'Clean now' }));
  expect(calls).toEqual(['dry', 'confirm', 'live']);
});

function storage(overrides: Partial<ReturnType<StoragePanelProps['useStorage']>> = {}): ReturnType<StoragePanelProps['useStorage']> {
  return { phase: 'ready', classes: { yours: [{ id: 'uploads', label: 'Uploads', bytes: '8 kB' }], automatic: [{ id: 'cache', label: 'Cache', bytes: '3 kB' }], shown: [{ id: 'exports', label: 'Exports', bytes: '1 kB' }] },
    summary: { total: '12 kB', groups: { yours: '8 kB', automatic: '3 kB', shown: '1 kB' } },
    outcomes: [], canConfirm: false, dryRun: vi.fn(), confirm: vi.fn(), cleanup: vi.fn(), ...overrides };
}

it('shows the total, category breakdown and separate label/size columns', () => {
  render(<StoragePanel useStorage={() => storage()} kit={{ Button: 'button' }} copy={copy} links={[]} />);
  const summary = screen.getByRole('region', { name: 'Storage breakdown' });
  expect(within(summary).getByRole('heading', { name: 'Total used' })).toBeVisible();
  expect(within(summary).getByText('12 kB')).toBeVisible();
  expect(within(summary).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Yours8 kB', 'Cleaned automatically3 kB', 'Shown only1 kB']);
  const yours = screen.getByRole('region', { name: 'Yours' });
  const row = within(yours).getByRole('listitem');
  expect(row).toHaveClass('jini-settings-row');
  expect(row.children[0]).toHaveTextContent(/^Uploads$/);
  expect(row.children[0]).toHaveClass('jini-settings-row-key', 'jini-page-header-text');
  expect(row.children[1]!.tagName).toBe('BDI');
  expect(row.children[1]).toHaveClass('jini-library-num');
  expect(row.children[1]).toHaveTextContent(/^8 kB$/);
});

it('gives each category an info tooltip instead of a paragraph explanation', () => {
  render(<StoragePanel useStorage={() => storage()} kit={{ Button: 'button' }} copy={copy} links={[]} />);
  expect(screen.getByRole('button', { name: 'Yours' })).toHaveAttribute('title', 'Files you manage. Remove them from their own screens.');
  expect(screen.getByRole('button', { name: 'Cleaned automatically' })).toHaveAttribute('title', 'Temporary and rebuildable files cleaned by the automatic policy.');
  expect(screen.getByRole('button', { name: 'Shown only' })).toHaveAttribute('title', 'Measured here; managed by the feature that created them.');
  expect(screen.queryByText('Files you manage. Remove them from their own screens.')).toBeNull();
});

it('groups cleanup, its explanation and the muted last-pass metadata in one card', () => {
  render(<StoragePanel useStorage={() => storage({ lastAutomaticPass: 'Dec 1, 2026 (measured only)' })} kit={{ Button: 'button' }} copy={copy} links={[]} />);
  const card = screen.getByRole('region', { name: 'Automatic cleanup' });
  const button = within(card).getByRole('button', { name: 'Preview cleanup' });
  expect(button.parentElement).toHaveClass('jini-toolbar');
  expect(button).toHaveClass('jini-btn-secondary');
  expect(within(card).getByRole('button', { name: 'Automatic cleanup' })).toHaveAttribute('title', 'Preview automatic cleanup before confirming any deletion.');
  const metadata = within(card).getByText('Last automatic pass: Dec 1, 2026 (measured only)');
  expect(metadata).toHaveClass('jini-field-hint');
  expect(button.parentElement).toContainElement(metadata);
});

it('puts related destinations in a wrapping row of secondary links', () => {
  const links = [{ label: 'Chats', href: '/chats' }, { label: 'Recovery', href: '/recovery' }, { label: 'Screenshots', href: '#screenshots' }];
  render(<StoragePanel useStorage={() => storage()} kit={{ Button: 'button' }} copy={copy} links={links} />);
  const nav = screen.getByRole('navigation', { name: 'Related screens' });
  expect(nav).toHaveClass('jini-page-actions');
  expect(within(nav).queryByRole('list')).toBeNull();
  for (const link of links) {
    expect(within(nav).getByRole('link', { name: link.label })).toHaveAttribute('href', link.href);
    expect(within(nav).getByRole('link', { name: link.label })).toHaveClass('jini-btn-secondary');
  }
});

it('styles loading without claiming the empty categories or a zero total', () => {
  render(<StoragePanel useStorage={() => storage({ phase: 'load', summary: undefined, classes: { yours: [], automatic: [], shown: [] } })} kit={{ Button: 'button' }} copy={copy} links={[]} />);
  expect(screen.getByRole('status')).toHaveTextContent('Loading…');
  expect(screen.getByRole('status')).toHaveClass('jini-notice');
  expect(screen.getByRole('region', { name: 'Storage breakdown' })).toHaveAttribute('aria-busy', 'true');
  expect(screen.queryByText('No files in this category.')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Preview cleanup' })).toBeNull();
});

it('shows measured empty categories and styles failures without hiding their messages', () => {
  render(<StoragePanel useStorage={() => storage({ classes: { yours: [], automatic: [], shown: [] }, summary: { total: '0 byte', groups: { yours: '0 byte', automatic: '0 byte', shown: '0 byte' } }, notice: 'Try again', failures: 'Disk unavailable' })} kit={{ Button: 'button' }} copy={copy} links={[]} />);
  expect(screen.getAllByText('No files in this category.')).toHaveLength(3);
  expect(screen.getByRole('status')).toHaveTextContent('Try again');
  expect(screen.getByRole('status')).toHaveClass('jini-notice');
  expect(screen.getByRole('alert')).toHaveTextContent('Failures: Disk unavailable');
  expect(screen.getByRole('alert')).toHaveClass('jini-notice-error');
});

it.each(['dry-run', 'live'] as const)('announces the %s phase without offering another action', phase => {
  render(<StoragePanel useStorage={() => storage({ phase })} kit={{ Button: 'button' }} copy={copy} links={[]} />);
  expect(screen.getByRole('status')).toHaveTextContent(phase === 'live' ? 'Cleaning up…' : 'Checking…');
  expect(screen.queryByRole('button', { name: 'Preview cleanup' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Clean now' })).toBeNull();
});

it('never exposes confirmation or live cleanup without a confirmable preview', () => {
  render(<StoragePanel useStorage={() => storage({ phase: 'confirm', canConfirm: false })} kit={{ Button: 'button' }} copy={copy} links={[]} />);
  expect(screen.queryByRole('button', { name: 'Confirm as owner' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Clean now' })).toBeNull();
});

it('uses translated presentation labels and preserves bidirectional sizes', () => {
  render(<StoragePanel useStorage={() => storage()} kit={{ Button: 'button' }} copy={copy} links={[]} translate={key => storageT({ locale: 'ar', key })} />);
  expect(screen.getByRole('heading', { name: 'إجمالي المساحة المستخدمة' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'Yours' })).toHaveAttribute('title', 'ملفات تديرها بنفسك. احذفها من شاشاتها الخاصة.');
  expect(screen.getByRole('region', { name: 'Yours' }).querySelector('bdi')).toHaveTextContent('8 kB');
});

it('uses the existing adaptive card grid rather than stretching category cards into a long stack', () => {
  render(<StoragePanel useStorage={() => storage()} kit={{ Button: 'button' }} copy={copy} links={[]} />);
  const categories = ['Yours', 'Cleaned automatically', 'Shown only'].map(name => screen.getByRole('region', { name }));
  expect(categories[0]!.parentElement).toHaveClass('jini-import-export-grid');
  expect(categories.every(card => card.parentElement === categories[0]!.parentElement)).toBe(true);
});

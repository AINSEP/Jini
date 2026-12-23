import { expect, it, vi } from 'vitest';
import { connectorsMenuItem } from '../composer-menu.js';
import { ConnectorError } from '../../core/errors.js';
import type { ConnectorsCopy } from '../../ports/index.js';

it('lists add, manage and one switch per added connector', async () => {
  const onToggle = vi.fn();
  const row = { transport: 'remote', url: null, auth: 'none' } as const;
  const item = connectorsMenuItem({
    installed: [{ ...row, id: 'a', title: 'Docs', status: 'connected' }, { ...row, id: 'b', title: 'Mail', status: 'disabled' }],
    copy: {} as ConnectorsCopy,
    onAdd: () => {}, onManage: () => {}, onToggle,
  });
  expect(item.submenu.map(({ label, checked }) => [label, checked])).toEqual([
    ['Add connector', undefined], ['Manage connectors', undefined], ['Docs', true], ['Mail', false],
  ]);
  await item.submenu[3]?.onSelect();
  expect(onToggle).toHaveBeenCalledWith('b', true);
});

it("words the failure row with the host's text", () => {
  const item = connectorsMenuItem({
    installed: [], copy: {} as ConnectorsCopy, onAdd: () => {}, onManage: () => {},
    failure: new ConnectorError({ code: 'CONNECTOR_LIST_FAILED', message: 'Could not load.' }),
    errorText: (code) => `translated ${code}`,
  });
  expect(item.submenu.at(-1)?.label).toBe('translated CONNECTOR_LIST_FAILED (CONNECTOR_LIST_FAILED)');
});

it('labels a connection that needs sign-in and sends it to Manage', async () => {
  const onManage = vi.fn();
  const onToggle = vi.fn();
  const item = connectorsMenuItem({
    installed: [{ id: 'a', title: 'Docs', status: 'needs_auth', transport: 'remote', url: null, auth: 'oauth' }],
    copy: { needsAuthStatus: 'Needs sign-in' } as ConnectorsCopy,
    onAdd: () => {}, onManage, onToggle,
  });
  const row = item.submenu.at(-1);
  expect([row?.label, row?.checked]).toEqual(['Docs (Needs sign-in)', undefined]);
  await row?.onSelect();
  expect(onManage).toHaveBeenCalledOnce();
  expect(onToggle).not.toHaveBeenCalled();
});

const remote = { transport: 'remote', url: null, auth: 'none' } as const;

it('says why a broken connection is unusable, and offers Retry only where the host can test it', async () => {
  const onManage = vi.fn();
  const onRetry = vi.fn();
  const base = {
    installed: [
      { ...remote, id: 'a', title: 'Docs', status: 'offline', reason: 'No answer.', code: 'MCP_TIMEOUT' },
      { ...remote, id: 'b', title: 'Mail', status: 'error' },
    ],
    copy: { offlineStatus: 'Offline', errorStatus: 'Error', retryAction: 'Retry' } as ConnectorsCopy,
    onAdd: () => {}, onManage, onToggle: () => {},
  } satisfies Parameters<typeof connectorsMenuItem>[0];
  const testable = connectorsMenuItem({ ...base, onRetry }).submenu.slice(2);
  expect(testable.map(({ label, checked }) => [label, checked])).toEqual([
    ['Docs (Offline: No answer. MCP_TIMEOUT) · Retry', undefined], ['Mail (Error) · Retry', undefined],
  ]);
  await testable[0]?.onSelect();
  expect(onRetry).toHaveBeenCalledWith('a');
  const fixed = connectorsMenuItem(base).submenu.slice(2);
  expect(fixed[1]?.label).toBe('Mail (Error)');
  await fixed[1]?.onSelect();
  expect(onManage).toHaveBeenCalledOnce();
});

it('disables a row while its connection is checked or its switch is being saved', () => {
  const item = connectorsMenuItem({
    installed: [
      { ...remote, id: 'a', title: 'Docs', status: 'checking' }, { ...remote, id: 'b', title: 'Mail', status: 'connected' },
      { ...remote, id: 'c', title: 'Notes', status: 'connected' }, { ...remote, id: 'd', title: 'Files', status: 'connected' },
    ],
    copy: { checkingStatus: 'Checking' } as ConnectorsCopy, onAdd: () => {}, onManage: () => {}, onToggle: () => {},
    checkingIds: new Set(['b']), pendingIds: new Set(['c']),
  });
  expect(item.submenu.slice(2).map(({ label, checked, disabled }) => [label, checked, disabled])).toEqual([
    ['Docs (Checking)', undefined, true], ['Mail (Checking)', undefined, true], ['Notes', true, true], ['Files', true, false],
  ]);
});

it('has no switches for a host that cannot turn connectors off, and re-reads on open', () => {
  const onOpen = vi.fn();
  const item = connectorsMenuItem({
    installed: [{ ...remote, id: 'a', title: 'Docs', status: 'connected' }],
    copy: {} as ConnectorsCopy, icon: 'plug', onAdd: () => {}, onManage: () => {}, onOpen,
  });
  expect(item.submenu.map(({ id }) => id)).toEqual(['add', 'manage']);
  expect(item.icon).toBe('plug');
  item.onSelect();
  expect(onOpen).toHaveBeenCalledOnce();
});

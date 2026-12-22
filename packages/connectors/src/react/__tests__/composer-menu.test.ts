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

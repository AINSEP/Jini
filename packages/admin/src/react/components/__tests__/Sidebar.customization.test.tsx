import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toWebMcpTools } from '@jini-ai/agentic/core';
import type { AgentModelContextToolRegistration } from '@jini-ai/agentic/dom';
import { useSerialWrites } from '@jini-ai/ui/panel-kit';
import * as sortableModel from '@jini-ai/ui/sortable';
import { SortableGroup, SortableGroups, SortableItem } from '@jini-ai/ui/sortable/react';
import { expect, it, vi } from 'vitest';
import { Sidebar, type SidebarPreferences } from '../Sidebar.js';
import { AdminShell } from '../../shell/AdminShell.js';
import { authenticated, baseFields, ports, renderWithKit } from '../../shell/__tests__/shell-fixture.js';

const groups = [
  { label: 'Work', items: [
    { id: 'inbox', label: 'Inbox', href: '/inbox' },
    { id: 'tasks', label: 'Tasks', href: '/tasks' },
  ] },
  { label: 'Library', items: [{ id: 'files', label: 'Files', href: '/files' }] },
];
const sortable = { ...sortableModel, SortableGroup, SortableGroups, SortableItem, useSerialWrites };
const defaults: SidebarPreferences = { order: { version: 1, groups: [] }, hiddenItemIds: [] };

function fixture(initial = defaults) {
  let current = initial;
  const load = vi.fn(async () => current);
  const save = vi.fn(async (prefs: SidebarPreferences) => { current = prefs; });
  const tools = new Map<string, AgentModelContextToolRegistration>();
  const agent = {
    modelContext: { registerTool: async ({ tool }: { tool: AgentModelContextToolRegistration }) => { tools.set(tool.name, tool); } },
    isEnabled: () => true, toWebMcpTools,
  };
  const mount = () => render(<Sidebar activeId="inbox" railOverride={false}>
    <Sidebar.CustomizableNav groups={groups} customization={{ port: { load, save }, sortable, agent }} />
  </Sidebar>);
  async function call(name: string, args: Record<string, unknown>) {
    const tool = await waitFor(() => {
      const found = tools.get(name);
      if (!found) throw new Error(`Tool not registered: ${name}`);
      return found;
    });
    await act(async () => { await tool.execute(args); });
  }
  return { load, save, mount, call };
}

function linkNames(): (string | null)[] {
  return screen.getAllByRole('link').map((link) => link.textContent);
}

async function openLinks(): Promise<HTMLElement> {
  const summary = await screen.findByText('Sidebar links');
  fireEvent.click(summary);
  return summary;
}

it('persists keyboard moves of links and groups through one port and restores them on remount', async () => {
  const { mount, save } = fixture();
  const view = mount();
  const inbox = await screen.findByRole('link', { name: 'Inbox' });
  await waitFor(() => expect(inbox).toHaveAttribute('aria-keyshortcuts', expect.stringContaining('Alt+ArrowDown')));
  inbox.focus();
  fireEvent.keyDown(inbox, { key: 'ArrowDown', altKey: true });
  await waitFor(() => expect(linkNames()).toEqual(['Tasks', 'Inbox', 'Files']));
  expect(inbox).toHaveFocus();
  expect(await screen.findByText('Moved Inbox.')).toBeInTheDocument();
  const group = screen.getByText('Work');
  group.focus();
  fireEvent.keyDown(group, { key: 'ArrowDown', altKey: true });
  await waitFor(() => expect(save).toHaveBeenLastCalledWith({
    order: { version: 1, groups: [{ id: 'Library', items: ['files'] }, { id: 'Work', items: ['tasks', 'inbox'] }] },
    hiddenItemIds: [],
  }));
  expect(linkNames()).toEqual(['Files', 'Tasks', 'Inbox']);
  view.unmount();
  mount();
  await waitFor(() => expect(linkNames()).toEqual(['Files', 'Tasks', 'Inbox']));
});

it('lets agent commands hide, reorder and show a link without losing its saved position', async () => {
  const { mount, call, save } = fixture();
  mount();
  await openLinks();
  await call('sidebar.set_visibility', { itemId: 'inbox', visible: false });
  expect(linkNames()).toEqual(['Tasks', 'Files']);
  expect(screen.getByRole('checkbox', { name: 'Inbox' })).not.toBeChecked();
  await call('sidebar.reorder', { itemId: 'inbox', groupId: 'Library', index: 0 });
  await call('sidebar.set_visibility', { itemId: 'inbox', visible: true });
  expect(linkNames()).toEqual(['Tasks', 'Inbox', 'Files']);
  expect(screen.getByRole('checkbox', { name: 'Inbox' })).toBeChecked();
  expect(save).toHaveBeenLastCalledWith({
    order: { version: 1, groups: [{ id: 'Work', items: ['tasks'] }, { id: 'Library', items: ['inbox', 'files'] }] },
    hiddenItemIds: [],
  });
  await call('sidebar.reorder', { itemId: 'files', index: 0 });
  expect(linkNames()).toEqual(['Tasks', 'Files', 'Inbox']);
  await call('sidebar.reorder', { itemId: 'tasks', groupId: 'Library' });
  expect(linkNames()).toEqual(['Files', 'Inbox', 'Tasks']);
});

it('resets the saved order and visibility together after a checkbox change', async () => {
  const { mount, save } = fixture({
    order: { version: 1, groups: [{ id: 'Library', items: ['files'] }, { id: 'Work', items: ['tasks', 'inbox'] }] },
    hiddenItemIds: [],
  });
  mount();
  await openLinks();
  fireEvent.click(screen.getByRole('checkbox', { name: 'Tasks' }));
  expect(linkNames()).toEqual(['Files', 'Inbox']);
  fireEvent.click(screen.getByRole('button', { name: 'Reset sidebar links' }));
  await waitFor(() => expect(save).toHaveBeenLastCalledWith(defaults));
  expect(linkNames()).toEqual(['Inbox', 'Tasks', 'Files']);
  expect(screen.getByRole('checkbox', { name: 'Tasks' })).toBeChecked();
});

it('shows default links and fixed copy if load fails without overwriting saved preferences', async () => {
  const { mount, load, save } = fixture();
  load.mockRejectedValueOnce(new Error('sensitive storage detail'));
  mount();
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load sidebar preferences. Default links are shown.');
  expect(linkNames()).toEqual(['Inbox', 'Tasks', 'Files']);
  await openLinks();
  expect(screen.getByRole('checkbox', { name: 'Inbox' })).toBeDisabled();
  expect(screen.queryByText('sensitive storage detail')).not.toBeInTheDocument();
  expect(save).not.toHaveBeenCalled();
});

it('places a native Sidebar links disclosure and the existing rail toggle on one footer row', async () => {
  fixture().mount();
  const summary = await openLinks();
  const details = summary.closest('details');
  const toggle = screen.getByRole('button', { name: 'Collapse sidebar' });
  const row = details?.parentElement;
  expect(details).toHaveAttribute('open');
  expect(row).toHaveStyle({ display: 'flex' });
  expect(row?.firstElementChild).toBe(details);
  expect(row?.lastElementChild).toContainElement(toggle);
  expect(screen.getAllByRole('checkbox')).toHaveLength(3);
});

it('uses the opt-in in the built-in shell and leaves custom footer content below the row', async () => {
  const { load, save } = fixture();
  const props = baseFields(ports('/'));
  renderWithKit(<AdminShell {...props} useHostSession={authenticated()}
    sidebarCustomization={{ port: { load, save }, sortable }}
    slots={{ ...props.slots, sidebarFooter: () => <p>Host footer</p> }} />);
  const nav = within(screen.getByRole('navigation'));
  const summary = await openLinks();
  expect(nav.getByRole('button', { name: 'Collapse sidebar' })).toBeInTheDocument();
  expect(nav.getByText('Host footer').previousElementSibling).toContainElement(summary);
});

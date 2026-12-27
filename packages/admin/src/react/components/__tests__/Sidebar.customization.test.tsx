import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AgentModelContextToolRegistration } from '@jini-ai/agentic/dom';
import { useSerialWrites } from '@jini-ai/ui/panel-kit';
import { applySortableCommand, emptySortableOrder, mergeSortableOrder, parseSortableOrder } from '@jini-ai/ui/sortable';
import { SortableGroup, SortableGroups, SortableItem } from '@jini-ai/ui/sortable/react';
import { expect, it, vi } from 'vitest';
import { Sidebar, type SidebarPreferences } from '../Sidebar.js';
import { createSidebarCustomization, type SidebarCustomizationKit } from '../sidebar-customization.js';
import { AdminKitProvider } from '../../kit.js';
import { AdminShell } from '../../shell/AdminShell.js';
import { authenticated, baseFields, ports, renderWithKit } from '../../shell/__tests__/shell-fixture.js';
import { fakeAdminKit } from '../../testing-kit.js';

const sidebarKit = {
  applySortableCommand, emptySortableOrder, mergeSortableOrder, parseSortableOrder,
  SortableGroup, SortableGroups, SortableItem, useSerialWrites,
} satisfies SidebarCustomizationKit;

const groups = [
  { label: 'Work', items: [
    { id: 'inbox', label: 'Inbox', href: '/inbox' },
    { id: 'tasks', label: 'Tasks', href: '/tasks' },
  ] },
  { label: 'Library', items: [{ id: 'files', label: 'Files', href: '/files' }] },
];
const defaults: SidebarPreferences = { order: { version: 1, groups: [] }, hiddenItemIds: [] };

function fixture(initial = defaults, options: { linksScroll?: 'page'; durable?: boolean } = {}) {
  let current = initial;
  const load = vi.fn(async () => current);
  const save = vi.fn(async (prefs: SidebarPreferences) => { current = prefs; });
  const tools = new Map<string, AgentModelContextToolRegistration>();
  const agent = {
    modelContext: { registerTool: async ({ tool }: { tool: AgentModelContextToolRegistration }) => { tools.set(tool.name, tool); } },
    isEnabled: () => true,
  };
  const customization = createSidebarCustomization({ port: { load, save }, agent, ...options }, { kit: sidebarKit });
  const mount = () => render(<Sidebar activeId="inbox" railOverride={false}>
    <Sidebar.CustomizableNav groups={groups} customization={customization} />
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
  return within(screen.getByRole('navigation')).getAllByRole('link').map((link) => link.textContent);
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

it('gives a group without a heading a named keyboard handle and no visible title', async () => {
  const { load, save } = fixture();
  render(<Sidebar activeId="inbox" railOverride={false}>
    <Sidebar.CustomizableNav groups={[{ items: [{ id: 'home', label: 'Home', href: '/' }] }, ...groups]}
      customization={createSidebarCustomization({ port: { load, save } }, { kit: sidebarKit })} />
  </Sidebar>);
  const handle = await screen.findByRole('group', { name: 'Ungrouped' });
  await waitFor(() => expect(handle).toHaveAttribute('aria-keyshortcuts', expect.stringContaining('Alt+ArrowDown')));
  expect(screen.queryByText('Ungrouped')).not.toBeInTheDocument();
  fireEvent.keyDown(handle, { key: 'ArrowDown', altKey: true });
  await waitFor(() => expect(linkNames()).toEqual(['Inbox', 'Tasks', 'Home', 'Files']));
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

it('groups the native Sidebar links disclosure and the existing rail toggle under the host styling hook', async () => {
  fixture().mount();
  const summary = await openLinks();
  const details = summary.closest('details');
  const toggle = screen.getByRole('button', { name: 'Collapse sidebar' });
  const row = details?.parentElement;
  expect(details).toHaveAttribute('open');
  expect(row).toHaveClass('jini-admin-sidebar-controls');
  expect(row).not.toHaveAttribute('style');
  expect(row?.firstElementChild).toBe(details);
  expect(row?.lastElementChild).toContainElement(toggle);
  expect(screen.getAllByRole('checkbox')).toHaveLength(3);
});

it('uses the opt-in in the built-in shell and leaves custom footer content below the row', async () => {
  const { load, save } = fixture();
  const props = baseFields(ports('/'));
  const useHostSerialWrites = vi.fn(useSerialWrites);
  const kit = { ...fakeAdminKit(), sidebarCustomization: { ...sidebarKit, useSerialWrites: useHostSerialWrites } };
  render(<AdminKitProvider kit={kit}>
    <AdminShell {...props} useHostSession={authenticated()}
      sidebarCustomization={createSidebarCustomization({ port: { load, save } })}
      slots={{ ...props.slots, sidebarFooter: () => <p>Host footer</p> }} />
  </AdminKitProvider>);
  const nav = within(screen.getByRole('navigation'));
  const summary = await openLinks();
  expect(nav.getByRole('button', { name: 'Collapse sidebar' })).toBeInTheDocument();
  expect(nav.getByText('Host footer').previousElementSibling).toContainElement(summary);
  expect(useHostSerialWrites).toHaveBeenCalled();
});

it('keeps distinct groups and their saved moves when translated headings collide', async () => {
  const { load, save } = fixture();
  const props = baseFields(ports('/'));
  const customization = createSidebarCustomization({ port: { load, save } }, { kit: sidebarKit });
  const panel = { id: 'files', description: 'Browse files.', render: () => null, nav: { label: 'Files', group: 'Library' } };
  const app = { ...props, panels: [...props.panels, panel], useHostSession: authenticated(), sidebarCustomization: customization };
  const view = renderWithKit(<AdminShell {...app} />);
  const library = await screen.findByText('Library');
  await waitFor(() => expect(library).toHaveAttribute('aria-keyshortcuts', expect.stringContaining('Alt+ArrowUp')));
  fireEvent.keyDown(library, { key: 'ArrowUp', altKey: true });
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  expect(linkNames()).toEqual(['Overview', 'Files', 'Records']);
  view.unmount();

  renderWithKit(<AdminShell {...app} translateNav={({ groups: source }) => source.map(({ label, items }) => (
    label ? { label: 'Same translation', items: items.map((item) => ({ ...item })) } : { items }
  ))} />);
  await waitFor(() => expect(linkNames()).toEqual(['Overview', 'Files', 'Records']));
  expect(screen.getAllByText('Same translation')).toHaveLength(2);
});

it('rejects duplicate custom group IDs before rendering the sortable model', () => {
  const { load, save } = fixture();
  expect(() => render(<Sidebar activeId="inbox" railOverride={false}>
    <Sidebar.CustomizableNav groups={groups} customization={createSidebarCustomization({ port: { load, save }, getGroupId: () => 'duplicate' }, { kit: sidebarKit })} />
  </Sidebar>)).toThrow('Sidebar group IDs must be non-empty and unique.');
  expect(load).not.toHaveBeenCalled();
});

it('uses a standalone host kit for sorting and agent commands without the shell provider', async () => {
  const { load, save } = fixture();
  const registerTool = vi.fn(async () => {});
  const customization = createSidebarCustomization({ port: { load, save }, agent: { modelContext: { registerTool }, isEnabled: () => true } }, { kit: sidebarKit });
  render(<Sidebar activeId="inbox" railOverride={false}><Sidebar.CustomizableNav groups={groups} customization={customization} /></Sidebar>);
  await waitFor(() => expect(registerTool).toHaveBeenCalledTimes(2));
  expect(screen.getByRole('group', { name: 'Sidebar order' })).toBeInTheDocument();
});

function measureSidebarRows(): () => void {
  // jsdom has no layout. Supply the real sensors with row geometry that follows the DOM order.
  const measure = HTMLElement.prototype.getBoundingClientRect;
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const row = this.matches('[data-part="group"], [data-part="item"], [data-part="header"]') ? this : undefined;
    const root = row?.closest('[data-part="root"]');
    if (!root || !row) return measure.call(this);
    const first = row.dataset['part'] === 'group' ? row.firstElementChild : row;
    const lines = [...root.querySelectorAll('[data-part="header"], [data-part="item"]')];
    const height = row.dataset['part'] === 'group' ? row.querySelectorAll('[data-part="item"]').length + 1 : 1;
    return new DOMRect(0, lines.indexOf(first!) * 30, 200, height * 30);
  });
  return () => geometry.mockRestore();
}

const mousePointer = { pointerId: 1, pointerType: 'mouse', isPrimary: true };

/** jsdom has no PointerEvent; keep the fields the sortable mouse sensor reads. */
function providePointerEvent(): void {
  if (typeof PointerEvent !== 'undefined') return;
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    readonly pointerType: string;
    readonly pointerId: number;
    readonly isPrimary: boolean;

    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerType = init.pointerType ?? '';
      this.pointerId = init.pointerId ?? 0;
      this.isPrimary = init.isPrimary ?? false;
    }
  });
}

async function mouseDrag(row: HTMLElement, fromY: number, toY: number, over: string): Promise<void> {
  const removeListener = vi.spyOn(document, 'removeEventListener');
  try {
    fireEvent.pointerDown(row, { ...mousePointer, button: 0, buttons: 1, clientX: 20, clientY: fromY });
    fireEvent.pointerMove(row, { ...mousePointer, buttons: 1, clientX: 20, clientY: fromY + 8 });
    await waitFor(() => expect(row.closest('[data-part="root"]')).toHaveAttribute('data-dragging'));
    fireEvent.pointerMove(row, { ...mousePointer, buttons: 1, clientX: 20, clientY: toY });
    expect(await screen.findByText(over)).toBeInTheDocument();
    fireEvent.pointerUp(document, { ...mousePointer, button: 0, clientX: 20, clientY: toY });
    await waitFor(() => expect(screen.getByRole('group', { name: 'Sidebar order' })).not.toHaveAttribute('data-dragging'));
    // The mouse sensor suppresses the trailing click after a drop. Wait for it to restore clicks
    // before opening the disclosure and using its checkbox.
    await waitFor(() => expect(removeListener).toHaveBeenCalledWith('click', expect.any(Function), { capture: true }));
  } finally { removeListener.mockRestore(); }
}

it('persists a mouse-dragged item, a mouse-dragged group, and a hidden link across remount', async () => {
  providePointerEvent();
  const restoreGeometry = measureSidebarRows();
  try {
    const { mount, save } = fixture();
    const view = mount();
    const inbox = await screen.findByRole('link', { name: 'Inbox' });
    await waitFor(() => expect(inbox).toHaveAttribute('aria-keyshortcuts'));
    await mouseDrag(inbox, 45, 105, 'Inbox is over Tasks.');
    await waitFor(() => expect(linkNames()).toEqual(['Tasks', 'Inbox', 'Files']));
    await mouseDrag(screen.getByText('Work'), 15, 110, 'Work is over Library.');
    await waitFor(() => expect(linkNames()).toEqual(['Files', 'Tasks', 'Inbox']));
    await openLinks();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Tasks' }));
    await waitFor(() => expect(save).toHaveBeenLastCalledWith({
      order: { version: 1, groups: [{ id: 'Library', items: ['files'] }, { id: 'Work', items: ['tasks', 'inbox'] }] },
      hiddenItemIds: ['tasks'],
    }));
    view.unmount();
    mount();
    await openLinks();
    const tasks = screen.getByRole('checkbox', { name: 'Tasks' });
    await waitFor(() => expect(tasks).not.toBeChecked());
    expect(linkNames()).toEqual(['Files', 'Inbox']);
    fireEvent.click(tasks);
    expect(linkNames()).toEqual(['Files', 'Tasks', 'Inbox']);
  } finally {
    restoreGeometry();
    vi.unstubAllGlobals();
  }
});

it('leaves scrolling to the host page on request and draws themed checkboxes', async () => {
  fixture(defaults, { linksScroll: 'page' }).mount();
  await openLinks();
  const checkbox = screen.getByRole('checkbox', { name: 'Tasks' });
  expect(checkbox).toHaveClass('jini-checkbox');
  const list = checkbox.closest<HTMLElement>('.jini-admin-sidebar-link-options');
  expect(list?.style.maxHeight).toBe('');
  expect(list?.style.overflow).toBe('');
});

it('in durable mode shows a change only once it is saved, and drops one that failed to save', async () => {
  const { mount, save } = fixture(defaults, { durable: true });
  let answer!: (error?: Error) => void;
  save.mockImplementation(() => new Promise<void>((resolve, reject) => {
    answer = (error) => (error ? reject(error) : resolve());
  }));
  mount();
  await openLinks();
  const hidden = () => screen.queryByRole('link', { name: 'Inbox' }) === null;
  const box = screen.getByRole('checkbox', { name: 'Inbox' });

  fireEvent.click(box);
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(hidden()).toBe(false);
  await act(async () => { answer(new Error('offline')); });
  expect(hidden()).toBe(false);
  expect(screen.getByRole('alert')).toHaveTextContent('Could not save sidebar preferences.');

  fireEvent.click(box);
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(hidden()).toBe(false);
  await act(async () => { answer(); });
  expect(hidden()).toBe(true);
  expect(screen.queryByRole('alert')).toBeNull();

  // The next write builds on what was saved: the failed one left nothing behind.
  fireEvent.click(screen.getByRole('checkbox', { name: 'Files' }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(3));
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ hiddenItemIds: ['inbox', 'files'] }));
  await act(async () => { answer(); });
});

// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { visibleCount } from '../src/core/chrome/fit.js';
import { ChromeMenu } from '../src/core/chrome/menu.js';
import { IconButton, ToolRow } from '../src/core/chrome/rows.js';
import { SheetMenuRow } from '../src/spreadsheets/react/index.js';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

describe('visibleCount', () => {
  const tool = { width: 32 };
  const separator = { width: 9, separator: true };

  it('keeps every item when the row is wide enough', () => {
    expect(visibleCount([tool, separator, tool], 73, 40)).toBe(3);
  });

  it('moves items from the right and leaves room for More tools', () => {
    expect(visibleCount([tool, tool, tool], 80, 40)).toBe(1);
  });

  it('never leaves a separator last', () => {
    expect(visibleCount([tool, separator, tool], 72, 40)).toBe(0 + 1);
  });
});

it('moves through a popup menu with the keyboard and returns focus on Escape', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const run = vi.fn();
  await act(async () => root.render(createElement(ChromeMenu, {
    label: 'File', trigger: 'File',
    items: [{ key: 'a', label: 'Rename', run }, { key: 's', separator: true }, { key: 'b', label: 'Trash', run: vi.fn() }],
  })));
  const trigger = host.querySelector('button')!;
  await act(async () => trigger.click());
  const [rename, trash] = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
  const press = (key: string) => act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); });
  rename!.focus();
  await press('ArrowDown');
  expect(document.activeElement).toBe(trash);
  await press('ArrowDown');
  expect(document.activeElement).toBe(rename);
  await press('Escape');
  expect(document.activeElement).toBe(trigger);
  expect(host.querySelector('[role="menu"]')).toBeNull();
  await act(async () => trigger.click());
  await act(async () => host.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click());
  expect(run).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
});

it('uses a single Tab stop and skips disabled tools when moving across groups', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const toolbar = (disabled = false) => createElement(ToolRow, {
    label: 'Editor tools', moreLabel: 'More tools', trailing: createElement(IconButton, { label: 'Present' }), items: [
      { key: 'undo', node: createElement(IconButton, { label: 'Undo' }) },
      { key: 'redo', node: createElement(IconButton, { label: 'Redo', disabled: true }) },
      { key: 'separator', separator: true },
      { key: 'insert', node: createElement(IconButton, { label: 'Insert', disabled }) },
    ],
  });
  await act(async () => root.render(toolbar()));
  const buttons = Array.from(host.querySelectorAll('button'));
  const [undo, , insert, present] = buttons;
  const tabStops = () => buttons.map(button => button.tabIndex);
  const key = (name: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));
  expect(host.querySelector('[role="toolbar"]')?.getAttribute('aria-label')).toBe('Editor tools');
  expect(host.querySelector('[role="separator"]')?.getAttribute('aria-orientation')).toBe('vertical');
  expect(tabStops()).toEqual([0, -1, -1, -1]);
  undo!.focus();
  key('ArrowRight');
  expect(document.activeElement).toBe(insert);
  expect(tabStops()).toEqual([-1, -1, 0, -1]);
  key('ArrowRight');
  expect(document.activeElement).toBe(present);
  key('ArrowRight');
  expect(document.activeElement).toBe(undo);
  key('End');
  expect(document.activeElement).toBe(present);
  key('ArrowLeft');
  expect(document.activeElement).toBe(insert);
  await act(async () => root.render(toolbar(true)));
  expect(tabStops()).toEqual([0, -1, -1, -1]);
  await act(async () => root.unmount());
});

it('runs spreadsheet tools through the grid command runner and translates their labels', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const run = vi.fn();
  await act(async () => root.render(createElement(SheetMenuRow, { chrome: { run }, locale: 'es' })));
  const toolbar = host.querySelector('[aria-label="Herramientas de hoja de cálculo"]')!;
  const filter = toolbar.querySelector<HTMLButtonElement>('[aria-label="Filtro"]')!;
  await act(async () => filter.click());
  expect(run).toHaveBeenCalledWith('filter');
  await act(async () => root.render(createElement(SheetMenuRow, { chrome: {}, locale: 'es' })));
  expect(host.contains(toolbar)).toBe(false);
  await act(async () => root.unmount());
});

/** Lets a test set the row's width; every tool measures 32px. */
function stubToolbarWidths() {
  // An open menu makes observers of its own, so each callback is kept under what it observes.
  const observers = new Map<Element, (entries: unknown[]) => void>();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: (entries: unknown[]) => void) {}
    observe(target: Element) { observers.set(target, this.callback); }
    disconnect() {}
  });
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(32);
  return (row: Element, width: number) => act(async () => observers.get(row)!([{ target: row, contentRect: { width } }]));
}

it('keeps a tool dialog and its typed text while the tool moves to More tools and back', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const resizeTo = stubToolbarWidths();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  function Harness() {
    const [open, setOpen] = useState(false);
    return createElement(ToolRow, { label: 'Editor tools', moreLabel: 'More tools', items: [
      { key: 'undo', node: createElement(IconButton, { label: 'Undo' }) },
      {
        key: 'note', node: createElement(IconButton, { label: 'Add note', onClick: () => setOpen(true) }),
        dialog: open && createElement('dialog', { open: true, 'aria-label': 'Note' }, createElement('input', { 'aria-label': 'Text' })),
      },
    ] });
  }
  await act(async () => root.render(createElement(Harness)));
  const row = host.querySelector('[role="toolbar"]')!;
  const tool = () => row.querySelector('[aria-label="Add note"]');
  await act(async () => (tool() as HTMLButtonElement).click());
  const input = host.querySelector('input')!;
  input.value = 'half-written';
  input.focus();

  await resizeTo(row, 64);
  expect(tool()).not.toBeNull();
  await resizeTo(row, 63);
  expect(tool()).toBeNull();
  expect(host.querySelector('dialog input')).toBe(input);
  expect(input.value).toBe('half-written');
  expect(document.activeElement).toBe(input);
  // Outside the toolbar, so the roving Tab stop never takes the dialog's controls.
  expect(row.contains(input)).toBe(false);
  expect(input.tabIndex).toBe(0);

  // The moved tool is still offered by the menu, with the dialog open beside it.
  await act(async () => row.querySelector<HTMLButtonElement>('[aria-label="More tools"]')!.click());
  expect(tool()?.closest('[data-menu-panel]')).not.toBeNull();
  expect(host.querySelector('dialog input')).toBe(input);

  await resizeTo(row, 400);
  expect(tool()?.closest('[data-menu-panel]')).toBeNull();
  expect(row.querySelector('[aria-label="More tools"]')).toBeNull();
  expect(host.querySelector('dialog input')).toBe(input);
  expect(input.value).toBe('half-written');
  await act(async () => root.unmount());
});

it('draws nothing beside the toolbar when no tool has a dialog', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  await act(async () => root.render(createElement(ToolRow, { label: 'Editor tools', moreLabel: 'More tools',
    items: [{ key: 'undo', node: createElement(IconButton, { label: 'Undo' }) }] })));
  expect(host.children).toHaveLength(1);
  expect(host.firstElementChild?.getAttribute('role')).toBe('toolbar');
  await act(async () => root.unmount());
});

import { StrictMode } from 'react';
import { act } from '@testing-library/react';
import { KitProvider, ToastRegion } from '../KitProvider.js';
import { useToast } from '../Kit.hooks.js';
import type { ToastService } from '../../toast.js';
import { createElement as h } from 'react';
import { render, fireEvent, screen, cleanup } from '@testing-library/react';
import { afterEach, beforeAll, it, expect, vi } from 'vitest';
import { Tabs, Menu, Dialog, TextField, TextArea, Select, Switch, IconButton } from '../facade.js';
import { createKit, describeKit } from '../kit.js';
import type { ReactKit } from '../types.js';
beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(() => cleanup());
it('native controls publish semantic change events on the focusable element', () => {
  const text = vi.fn(), area = vi.fn(), select = vi.fn(), toggle = vi.fn();
  const view = render(h('div', null,
    h(TextField, { label: 'Name', value: '', onValueChange: text, attrs: { 'data-agent-element': 'name' } }),
    h(TextArea, { label: 'Body', value: '', onValueChange: area }),
    h(Select, { label: 'Option', value: 'a', options: [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }], onValueChange: select }),
    h(Switch, { label: 'Enable', checked: false, onCheckedChange: toggle }),
    h(IconButton, { label: 'Remove', children: '×' }),
  ));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ada' } });
  fireEvent.change(screen.getByLabelText('Body'), { target: { value: 'Example' } });
  fireEvent.change(screen.getByLabelText('Option'), { target: { value: 'b' } });
  fireEvent.click(screen.getByRole('switch'));
  expect(text).toHaveBeenCalledWith({ value: 'Ada' }); expect(area).toHaveBeenCalledWith({ value: 'Example' }); expect(select).toHaveBeenCalledWith({ value: 'b' });
  expect(toggle).toHaveBeenCalledWith({ checked: true });
  expect(view.container.querySelector('[data-agent-element="name"]')?.tagName).toBe('INPUT');
  expect(screen.getByRole('button', { name: 'Remove' }).textContent).toBe('×');
});
it('tabs rove with keyboard, skip disabled tabs and associate panels', () => {
  const onValueChange = vi.fn();
  render(h(Tabs, { label: 'Sections', value: 'a', onValueChange,
    items: [{ id: 'a', label: 'Alpha', content: 'First' }, { id: 'b', label: 'Blocked', content: 'Blocked panel', disabled: true }, { id: 'c', label: 'Charlie', content: 'Last' }] }));
  const alpha = screen.getByRole('tab', { name: 'Alpha' }), charlie = screen.getByRole('tab', { name: 'Charlie' });
  alpha.focus(); fireEvent.keyDown(alpha, { key: 'ArrowRight' });
  expect(onValueChange).toHaveBeenCalledWith({ value: 'c' }); expect(document.activeElement).toBe(charlie);
  expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(alpha.id);
  fireEvent.keyDown(charlie, { key: 'Home' }); expect(document.activeElement).toBe(alpha);
});
it('menu supports safe keyboard selection and Escape restoration', () => {
  const onPress = vi.fn();
  render(h(Menu, { label: 'Actions', items: [{ id: 'a', label: 'Archive', onPress }, { id: 'b', label: 'Blocked', disabled: true, onPress }, { id: 'c', label: 'Copy', onPress }] }));
  const trigger = screen.getByRole('button', { name: 'Actions' });
  fireEvent.keyDown(trigger, { key: 'ArrowDown' }); expect(document.activeElement?.textContent).toBe('Archive');
  fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Archive' }), { key: 'ArrowDown' }); expect(document.activeElement?.textContent).toBe('Copy');
  fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Copy' }), { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull(); expect(document.activeElement).toBe(trigger); expect(onPress).not.toHaveBeenCalled();
  fireEvent.click(trigger); fireEvent.click(screen.getByRole('menuitem', { name: 'Archive' }));
  expect(onPress).toHaveBeenCalledTimes(1); expect(document.activeElement).toBe(trigger);
});
it('dialog remains controlled while pending and restores focus on close', () => {
  const trigger = document.createElement('button'); document.body.append(trigger); trigger.focus();
  const onClose = vi.fn(), props = { open: true, title: 'Edit record', pending: true, onClose, children: 'Example' };
  const view = render(h(Dialog, props));
  const dialog = screen.getByRole('dialog');
  fireEvent(dialog, new Event('cancel', { cancelable: true })); fireEvent.click(dialog); expect(onClose).not.toHaveBeenCalled();
  view.rerender(h(Dialog, { ...props, pending: false }));
  fireEvent(dialog, new Event('cancel', { cancelable: true })); expect(onClose).toHaveBeenCalledTimes(1);
  view.rerender(h(Dialog, { ...props, open: false })); expect(document.activeElement).toBe(trigger); trigger.remove();
});
it('kit resolution rejects invalid runtime components and reports override provenance', () => {
  expect(() => createKit({ components: { Button: null } as unknown as Partial<ReactKit> })).toThrow('not a component');
  const kit = createKit({ components: { Notice: () => null, Badge: () => null } }, { id: 'house' });
  expect(describeKit({ kit }).coverage.filter(row => row.source === 'override').map(row => row.component)).toEqual(['Notice', 'Badge']);
  expect(describeKit({ kit }).fallbacks).toContain('ConfirmDialog');
});

it('an owned toast service survives StrictMode effect replay and disposes on actual unmount', async () => {
  let service: ToastService | undefined;
  function Probe() { service = useToast({}); return h(ToastRegion); }
  const view = render(h(StrictMode, null, h(KitProvider, { children: h(Probe) })));
  await act(async () => { await Promise.resolve(); service!.push({ message: 'Saved', durationMs: 0 }); });
  expect(screen.getByRole('status').textContent).toBe('Saved×');
  view.unmount(); await Promise.resolve();
  expect(() => service!.push({ message: 'Unmounted' })).toThrow('disposed');
});

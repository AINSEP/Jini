import { useNativeToast } from '../native/Controls.hooks.js';
import { createElement as h, createRef, type MouseEvent as ReactMouseEvent } from 'react';
import { render, renderHook, fireEvent, screen, cleanup } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { nativeKit } from '../native/index.js';
import { useNativeCheckbox, useNativeNotice, useNativeSpinner } from '../native/Controls.hooks.js';
import { useNativeDialog } from '../native/Dialog.hooks.js';
import type { ConfirmController, DialogProps, SwitchProps } from '../types.js';

beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); document.body.innerHTML = ''; });

it('defaults an omitted role to checkbox addressing and delivers checked changes', () => {
  function Checkbox(required: SwitchProps) {
    const vm = useNativeCheckbox(required);
    return h('label', { htmlFor: vm.id }, h('input', vm.props), vm.label);
  }
  const onCheckedChange = vi.fn();
  const props = { label: 'Include archived reports', checked: false, onCheckedChange };
  const view = render(h(Checkbox, props));
  const checkbox = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include archived reports' });
  expect(checkbox.getAttribute('data-agent-element')).toMatch(/^kit-.*-checkbox$/);
  expect(checkbox.getAttribute('role')).toBeNull();
  expect(checkbox.checked).toBe(false);
  fireEvent.click(checkbox);
  expect(onCheckedChange.mock.calls).toEqual([[{ checked: true }]]);
  view.rerender(h(Checkbox, { ...props, checked: true }));
  expect(checkbox.checked).toBe(true);
});

describe('native status controls', () => {
  it('a danger notice maps to the error class and alert role', () => {
    expect(renderHook(() => useNativeNotice({ children: 'Broken', tone: 'danger' })).result.current.props)
      .toMatchObject({ className: 'jini-notice jini-notice-error', role: 'alert', 'data-jini-variant': 'danger' });
    expect(renderHook(() => useNativeNotice({ children: 'Heads up', tone: 'warning' })).result.current.props)
      .toMatchObject({ className: 'jini-notice jini-notice-warning', role: 'status' });
    expect(renderHook(() => useNativeNotice({ children: 'Fyi' })).result.current.props.className).toBe('jini-notice jini-notice-info');
  });

  it('a spinner names itself Loading unless given a label', () => {
    expect(renderHook(() => useNativeSpinner({})).result.current.props['aria-label']).toBe('Loading');
    expect(renderHook(() => useNativeSpinner({ label: 'Saving' })).result.current.props['aria-label']).toBe('Saving');
  });
});

it('keeps a custom part and accessible name on the native icon button that dispatches the action', () => {
  const order: string[] = [];
  const onPress = vi.fn(() => { order.push('press'); });
  const onClick = vi.fn((event: ReactMouseEvent<HTMLButtonElement>) => {
    order.push('click');
    return { currentTarget: event.currentTarget, nativeEvent: event.nativeEvent };
  });
  const props = { label: 'Refresh reports', onPress, onClick };
  const view = render(h(nativeKit.IconButton, props));
  const button = screen.getByRole('button', { name: 'Refresh reports' });
  expect(button.getAttribute('data-jini-part')).toBe('kit.icon-button');
  expect(button.title).toBe('Refresh reports');
  const custom = { ...props, title: 'Reload from source', attrs: { 'data-jini-part': 'reports.refresh' } };
  view.rerender(h(nativeKit.IconButton, custom));
  expect(button.getAttribute('data-jini-part')).toBe('reports.refresh');
  expect(button.title).toBe('Reload from source');
  const click = new MouseEvent('click', { bubbles: true });
  fireEvent(button, click);
  // onPress keeps the shared ActionPort shape: called with exactly one empty object.
  expect(onPress.mock.calls).toEqual([[{}]]);
  expect(onClick).toHaveBeenCalledTimes(1);
  expect(onClick.mock.results[0]?.value.currentTarget).toBe(button);
  expect(onClick.mock.results[0]?.value.nativeEvent).toBe(click);
  expect(order).toEqual(['press', 'click']);
  view.rerender(h(nativeKit.IconButton, { ...custom, pending: true }));
  fireEvent.click(button);
  view.rerender(h(nativeKit.IconButton, { ...custom, disabled: true }));
  fireEvent.click(button);
  expect(onPress).toHaveBeenCalledTimes(1);
  expect(onClick).toHaveBeenCalledTimes(1);
});

it('runs either native icon button callback alone', () => {
  const onPress = vi.fn();
  const view = render(h(nativeKit.IconButton, { label: 'Press only', onPress }));
  fireEvent.click(screen.getByRole('button', { name: 'Press only' }));
  expect(onPress.mock.calls).toEqual([[{}]]);
  view.unmount();
  const onClick = vi.fn((event: ReactMouseEvent<HTMLButtonElement>) => event.currentTarget);
  render(h(nativeKit.IconButton, { label: 'Click only', onClick }));
  const button = screen.getByRole('button', { name: 'Click only' });
  fireEvent.click(button);
  expect(onClick).toHaveBeenCalledTimes(1);
  expect(onClick.mock.results[0]?.value).toBe(button);
  // A bare icon button with neither callback is still clickable without throwing.
  render(h(nativeKit.IconButton, { label: 'No handler' }));
  expect(() => fireEvent.click(screen.getByRole('button', { name: 'No handler' }))).not.toThrow();
});

describe('native dialog', () => {
  // jsdom has no showModal/close; a browser does. Install them so the browser path runs.
  function withModalApi() {
    const showModal = vi.fn(function (this: HTMLDialogElement) { this.setAttribute('open', ''); });
    const close = vi.fn(function (this: HTMLDialogElement) { this.removeAttribute('open'); });
    Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: showModal });
    Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: close });
    return { showModal, close, restore() {
      delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).showModal;
      delete (HTMLDialogElement.prototype as Partial<HTMLDialogElement>).close;
    } };
  }

  it('opens modally through showModal and closes through close() in a browser', () => {
    const api = withModalApi();
    try {
      const props = { open: true, title: 'Edit', onClose() {} };
      const view = render(h(nativeKit.Dialog, props));
      expect(api.showModal).toHaveBeenCalledTimes(1);
      view.rerender(h(nativeKit.Dialog, { ...props, open: false }));
      expect(api.close).toHaveBeenCalledTimes(1);
    } finally { api.restore(); }
  });

  it('does not reopen an already-open dialog nor close one the browser already closed', () => {
    const api = withModalApi();
    try {
      const props = { open: true, title: 'Edit', onClose() {}, attrs: { open: true } as unknown as NonNullable<DialogProps['attrs']> };
      const view = render(h(nativeKit.Dialog, props));
      expect(api.showModal).not.toHaveBeenCalled();
      screen.getByRole('dialog', { hidden: true }).removeAttribute('open');
      view.rerender(h(nativeKit.Dialog, { ...props, attrs: {}, open: false }));
      expect(api.close).not.toHaveBeenCalled();
    } finally { api.restore(); }
  });

  it('falls back to focusing the dialog itself when it has no autofocus target or close button', () => {
    function Bare() { const vm = useNativeDialog({ open: true, title: 'Bare', onClose() {} }); return h('dialog', vm.props, 'content'); }
    render(h(Bare));
    expect(document.activeElement?.tagName).toBe('DIALOG');
  });

  it('can show an icon close button with a localized name and tooltip', () => {
    const onClose = vi.fn();
    render(h(nativeKit.Dialog, { open: true, title: 'Edit', closeAsIcon: true, closeLabel: 'Fermer', onClose }));
    const close = screen.getByRole('button', { name: 'Fermer' });
    expect(close.getAttribute('title')).toBe('Fermer');
    expect(close.textContent).toBe('×');
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('closes on its own close button and on a backdrop click, but not on a click inside', () => {
    const onClose = vi.fn();
    render(h(nativeKit.Dialog, { open: true, title: 'Edit', onClose, children: h('p', null, 'Body') }));
    fireEvent.click(screen.getByText('Body'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('dialog'));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('a click with coordinates closes only when it lands outside the dialog box (the backdrop)', () => {
    const onClose = vi.fn();
    render(h(nativeKit.Dialog, { open: true, title: 'Edit', onClose, children: h('p', null, 'Body') }));
    const dialog = screen.getByRole('dialog');
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({ left: 100, right: 300, top: 50, bottom: 250 } as DOMRect);
    // Padding inside the box, e.g. where a native date/select popup was just dismissed.
    fireEvent.click(dialog, { clientX: 150, clientY: 100 });
    expect(onClose).not.toHaveBeenCalled();
    for (const [clientX, clientY] of [[50, 100], [350, 100], [150, 10], [150, 300]]) fireEvent.click(dialog, { clientX, clientY });
    expect(onClose).toHaveBeenCalledTimes(4);
  });

  it('a pending dialog ignores its close button', () => {
    const onClose = vi.fn();
    const { result } = renderHook(() => useNativeDialog({ open: false, title: 'Edit', onClose, pending: true }));
    expect(result.current.closeProps.disabled).toBe(true);
    result.current.closeProps.onPress();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('the confirm dialog routes a native cancel to requestDismiss with reason close', () => {
    const requestDismiss = vi.fn(() => true), focusInitial = vi.fn();
    const controller: ConfirmController = {
      open: true, pending: false, title: 'Delete', body: null, consequence: undefined, error: null, titleAttrs: { id: 't' },
      frameAttrs: { id: 'f', role: 'alertdialog', 'aria-labelledby': 't' }, cancel: { children: 'Cancel' }, confirm: { children: 'Delete' },
      boundaryRef: createRef(), overlayContainer: null, agentMayConfirm: true, requestDismiss, focusInitial, nativeActions: true,
    };
    render(h(nativeKit.ConfirmDialog, { controller }));
    expect(focusInitial).toHaveBeenCalledWith({});
    fireEvent(screen.getByRole('alertdialog'), new Event('cancel', { cancelable: true }));
    expect(requestDismiss).toHaveBeenCalledWith({ reason: 'close' });
  });
});

describe('native tabs', () => {
  const items = [{ id: 'a', label: 'Alpha', content: 'First' }, { id: 'b', label: 'Bravo', content: 'Second' }, { id: 'c', label: 'Charlie', content: 'Third' }];

  it('selects the first enabled tab when the value matches none, and reports clicks', () => {
    const onValueChange = vi.fn();
    render(h(nativeKit.Tabs, { label: 'Sections', value: 'missing', onValueChange, items }));
    expect(screen.getByRole('tab', { name: 'Alpha' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: 'Bravo' }));
    expect(onValueChange).toHaveBeenCalledWith({ value: 'b' });
  });

  it('End jumps to the last tab, ArrowLeft wraps, other keys do nothing', () => {
    const onValueChange = vi.fn();
    render(h(nativeKit.Tabs, { label: 'Sections', value: 'a', onValueChange, items }));
    const alpha = screen.getByRole('tab', { name: 'Alpha' });
    fireEvent.keyDown(alpha, { key: 'End' });
    expect(onValueChange).toHaveBeenLastCalledWith({ value: 'c' });
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Charlie' }));
    fireEvent.keyDown(alpha, { key: 'ArrowLeft' });
    expect(onValueChange).toHaveBeenLastCalledWith({ value: 'c' });
    onValueChange.mockClear();
    fireEvent.keyDown(alpha, { key: 'a' });
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it('a tab list with every tab disabled ignores navigation keys', () => {
    const onValueChange = vi.fn();
    render(h(nativeKit.Tabs, { label: 'Sections', value: 'a', onValueChange, items: items.map(item => ({ ...item, disabled: true })) }));
    fireEvent.keyDown(screen.getByRole('tab', { name: 'Alpha' }), { key: 'Home' });
    expect(onValueChange).not.toHaveBeenCalled();
  });
});

describe('native menu', () => {
  const items = (onPress = vi.fn()) => [
    { id: 'a', label: 'Archive', onPress }, { id: 'b', label: 'Blocked', disabled: true, onPress },
    { id: 'c', label: 'Copy', onPress }, { id: 'd', label: 'Delete', onPress, attrs: { 'data-jini-variant': 'danger' } },
  ];
  const open = () => { fireEvent.click(screen.getByRole('button', { name: 'Actions' })); return screen.getByRole('menu'); };

  it('marks danger items and moves focus with Home, End and ArrowUp, skipping disabled items', () => {
    render(h(nativeKit.Menu, { label: 'Actions', items: items() }));
    open();
    expect(screen.getByRole('menuitem', { name: 'Delete' }).className).toBe('jini-row-menu-item jini-btn-danger');
    expect(screen.getByRole('menuitem', { name: 'Archive' }).className).toBe('jini-row-menu-item');
    const archive = screen.getByRole('menuitem', { name: 'Archive' });
    fireEvent.keyDown(archive, { key: 'ArrowUp' });
    expect(document.activeElement?.textContent).toBe('Delete');
    fireEvent.keyDown(document.activeElement!, { key: 'Home' });
    expect(document.activeElement?.textContent).toBe('Archive');
    fireEvent.keyDown(archive, { key: 'End' });
    expect(document.activeElement?.textContent).toBe('Delete');
    fireEvent.keyDown(document.activeElement!, { key: 'x' });
    expect(document.activeElement?.textContent).toBe('Delete');
  });

  it('arrow keys step from the focused item by its place among enabled items, not among all items', () => {
    render(h(nativeKit.Menu, { label: 'Actions', items: items() }));
    open();
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Copy' }), { key: 'ArrowUp' });
    expect(document.activeElement?.textContent).toBe('Archive');
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Copy' }), { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toBe('Delete');
    fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Delete' }), { key: 'ArrowDown' });
    expect(document.activeElement?.textContent).toBe('Archive');
  });

  it('Tab closes without returning focus to the trigger', () => {
    render(h(nativeKit.Menu, { label: 'Actions', items: items() }));
    open();
    const archive = screen.getByRole('menuitem', { name: 'Archive' });
    fireEvent.keyDown(archive, { key: 'Tab' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).not.toBe(screen.getByRole('button', { name: 'Actions' }));
  });

  it('a pointerdown outside closes it; inside the menu or on the trigger keeps it open', () => {
    render(h(nativeKit.Menu, { label: 'Actions', items: items() }));
    open();
    fireEvent.pointerDown(screen.getByRole('menuitem', { name: 'Copy' }));
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Actions' }));
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('flips above the trigger when there is no room below, clamped to the viewport', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.getAttribute('role') === 'menu'
        ? ({ top: 0, bottom: 120, left: 0, right: 200, width: 200, height: 120 } as DOMRect)
        : ({ top: 700, bottom: 730, left: 900, right: 1000, width: 100, height: 30 } as DOMRect);
    });
    render(h(nativeKit.Menu, { label: 'Actions', items: items() }));
    const menu = open();
    // window.innerHeight is 768 in jsdom: 730 + 120 + 4 overflows, so it opens at 700 - 120 - 4.
    expect(menu.style.top).toBe('576px');
    expect(menu.style.left).toBe(`${Math.min(1000 - 200, window.innerWidth - 200 - 4)}px`);
  });

  it('a disabled trigger ignores arrow keys', () => {
    render(h(nativeKit.Menu, { label: 'Actions', items: items(), disabled: true }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Actions' }), { key: 'ArrowDown' });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

it('a danger toast is an alert; every other tone is a polite status', () => {
    expect(renderHook(() => useNativeToast({ message: 'Failed', tone: 'danger' })).result.current.props).toMatchObject({ role: 'alert', 'data-jini-variant': 'danger' });
    expect(renderHook(() => useNativeToast({ message: 'Saved' })).result.current.props).toMatchObject({ role: 'status', 'data-jini-variant': 'info' });
  });

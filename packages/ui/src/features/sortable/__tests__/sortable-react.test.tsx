import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as sortable from '../index.js';
import { useSortableNav } from '../react/context.js';
import { SortableGroup, SortableGroups, SortableItem } from '../react/index.js';

it('reports the keyboard move as a reusable command without replacing host row content', () => {
  const onOrderChange = vi.fn();
  render(<SortableGroups order={sortable.emptySortableOrder()} label="Pages" onOrderChange={onOrderChange}>
    <SortableGroup id="work" label="Work" header={<h2>Work</h2>}>
      <SortableItem id="inbox" label="Inbox"><a href="/inbox">Inbox</a></SortableItem>
      <SortableItem id="tasks" label="Tasks"><a href="/tasks">Tasks</a></SortableItem>
    </SortableGroup>
  </SortableGroups>);
  const item = screen.getByRole('link', { name: 'Inbox' });
  expect(item).toHaveAttribute('href', '/inbox');
  expect(item.closest('[data-part="item"]')).toHaveAttribute('data-handle', 'item:inbox');
  fireEvent.keyDown(item, { key: 'ArrowDown', altKey: true });
  expect(onOrderChange).toHaveBeenCalledExactlyOnceWith({ version: 1, groups: [{ id: 'work', items: ['tasks', 'inbox'] }] }, {
    command: { type: 'move-item', group: 'work', item: 'inbox', anchor: 'tasks', position: 'after' },
  });
});

it('adds sortable ARIA without losing the host link attributes on unmount', () => {
  const view = render(<SortableGroups order={sortable.emptySortableOrder()} label="Pages" onOrderChange={vi.fn()}>
    <SortableGroup id="work" label="Work" header={<h2>Work</h2>}>
      <SortableItem id="inbox" label="Inbox">
        <a href="/inbox" aria-describedby="inbox-help" aria-keyshortcuts="Alt+I">Inbox</a>
        <span id="inbox-help">Opens unread messages</span>
      </SortableItem>
    </SortableGroup>
  </SortableGroups>);
  const link = screen.getByRole('link', { name: 'Inbox' });
  const description = link.getAttribute('aria-describedby');
  const shortcuts = link.getAttribute('aria-keyshortcuts');
  view.unmount();
  expect(link).toHaveAttribute('aria-describedby', 'inbox-help');
  expect(link).toHaveAttribute('aria-keyshortcuts', 'Alt+I');
  expect(description).toMatch(/^inbox-help \S+$/);
  expect(shortcuts).toBe('Alt+I Shift+F10 Alt+ArrowUp Alt+ArrowDown');
});

function ReplacingInboxLink() {
  const [replaced, setReplaced] = useState(false);
  return <a key={String(replaced)} href="/inbox" aria-describedby="inbox-help" aria-keyshortcuts="Alt+I"
    onClick={(event) => { event.preventDefault(); setReplaced(true); }}>
    {replaced ? 'New inbox link' : 'Inbox'}
  </a>;
}

it('moves sortable ARIA to the new link when host state replaces the focusable node', async () => {
  render(<SortableGroups order={sortable.emptySortableOrder()} label="Pages" onOrderChange={vi.fn()}>
    <SortableGroup id="work" label="Work" header={<h2>Work</h2>}>
      <SortableItem id="inbox" label="Inbox"><ReplacingInboxLink /></SortableItem>
    </SortableGroup>
  </SortableGroups>);
  const firstLink = screen.getByRole('link', { name: 'Inbox' });
  const description = firstLink.getAttribute('aria-describedby');
  expect(description).toMatch(/^inbox-help \S+$/);

  fireEvent.click(firstLink);
  const newLink = screen.getByRole('link', { name: 'New inbox link' });
  expect(newLink).not.toBe(firstLink);
  await waitFor(() => expect(newLink).toHaveAttribute('aria-describedby', description));
  expect(newLink).toHaveAttribute('aria-keyshortcuts', 'Alt+I Shift+F10 Alt+ArrowUp Alt+ArrowDown');
  expect(firstLink).toHaveAttribute('aria-describedby', 'inbox-help');
  expect(firstLink).toHaveAttribute('aria-keyshortcuts', 'Alt+I');
});

it('removes only sortable ARIA tokens on cleanup after the host appends its own', () => {
  const view = render(<SortableGroups order={sortable.emptySortableOrder()} label="Pages" onOrderChange={vi.fn()}>
    <SortableGroup id="work" label="Work" header={<h2>Work</h2>}>
      <SortableItem id="inbox" label="Inbox">
        <a href="/inbox" aria-describedby="inbox-help" aria-keyshortcuts="Alt+I Shift+F10">Inbox</a>
      </SortableItem>
    </SortableGroup>
  </SortableGroups>);
  const link = screen.getByRole('link', { name: 'Inbox' });
  const description = link.getAttribute('aria-describedby');
  const shortcuts = link.getAttribute('aria-keyshortcuts');
  expect(description).toMatch(/^inbox-help \S+$/);

  link.setAttribute('aria-describedby', `${description} host-status`);
  link.setAttribute('aria-keyshortcuts', `${shortcuts} Alt+H`);
  view.unmount();

  expect(link).toHaveAttribute('aria-describedby', 'inbox-help host-status');
  expect(link).toHaveAttribute('aria-keyshortcuts', 'Alt+I Shift+F10 Alt+H');
  expect(shortcuts).toBe('Alt+I Shift+F10 Alt+ArrowUp Alt+ArrowDown');
});

it('ignores a command for a stale row but propagates an unexpected application error', () => {
  const onOrderChange = vi.fn();
  const { result } = renderHook(() => useSortableNav().commit, { wrapper: ({ children }) => (
    <SortableGroups order={sortable.emptySortableOrder()} label="Pages" onOrderChange={onOrderChange}>
      <SortableGroup id="work" label="Work" header={children} />
    </SortableGroups>
  ) });
  const target = { kind: 'group', id: 'work' } as const;
  result.current({ type: 'move-group', group: 'work', anchor: 'missing', position: 'after' }, target);
  expect(onOrderChange).not.toHaveBeenCalled();

  const failure = new TypeError('Unexpected move failure');
  const apply = vi.spyOn(sortable, 'applySortableCommand').mockImplementationOnce(() => { throw failure; });
  try {
    expect(() => result.current({ type: 'reset' }, target)).toThrow(failure);
    expect(onOrderChange).not.toHaveBeenCalled();
  } finally {
    apply.mockRestore();
  }
});


const mousePointer = { pointerId: 1, pointerType: 'mouse', isPrimary: true };

beforeEach(() => {
  if (typeof PointerEvent !== 'undefined') return;
  // Older DOM test environments lack PointerEvent; retain the fields the sensor reads.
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
});
afterEach(() => vi.unstubAllGlobals());

function sortableRect(this: HTMLElement): DOMRect {
  const rows: Record<string, [number, number]> = {
    'group:work': [0, 90], 'item:inbox': [30, 30], 'item:tasks': [60, 30],
    'group:personal': [100, 90], 'item:notes': [130, 30],
  };
  const [top, height] = rows[this.dataset['handle'] ?? ''] ?? [0, 0];
  return new DOMRect(0, top, 100, height);
}

it.each([
  ['mouse', 'item', true], ['touch', 'item', true], ['mouse', 'group', true], ['touch', 'group', true],
  ['mouse', 'item', false], ['touch', 'item', false],
] as const)('rejects a %s drop of kind %s outside every target (with an outside move: %s)', async (sensor, kind, outsideMove) => {
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(sortableRect);
  const onOrderChange = vi.fn();
  const translate = vi.fn((message: string) => message);

  try {
    const { container } = render(<SortableGroups order={sortable.emptySortableOrder()} label="Pages"
      onOrderChange={onOrderChange} translate={translate}>
      <SortableGroup id="work" label="Work" header={<h2>Work</h2>}>
        <SortableItem id="inbox" label="Inbox"><a href="/inbox">Inbox</a></SortableItem>
        <SortableItem id="tasks" label="Tasks"><a href="/tasks">Tasks</a></SortableItem>
      </SortableGroup>
      <SortableGroup id="personal" label="Personal" header={<h2>Personal</h2>}>
        <SortableItem id="notes" label="Notes"><a href="/notes">Notes</a></SortableItem>
      </SortableGroup>
    </SortableGroups>);
    const start = kind === 'item' ? screen.getByRole('link', { name: 'Inbox' }) : screen.getByRole('heading', { name: 'Work' });
    const startY = kind === 'item' ? 45 : 15;
    // TouchSensor listens on the original target, even when the preview reparents the row.
    const moveTarget = sensor === 'touch' ? start : document;
    const touch = (clientX: number, clientY: number) => ({ identifier: 0, target: start, clientX, clientY });
    if (sensor === 'mouse') {
      fireEvent.pointerDown(start, { ...mousePointer, clientX: 20, clientY: startY });
      fireEvent.pointerMove(document, { ...mousePointer, clientX: 20, clientY: startY + 10 });
    } else {
      fireEvent.touchStart(start, { touches: [touch(20, startY)] });
      await waitFor(() => expect(screen.getByRole('group', { name: 'Pages' })).toHaveAttribute('data-dragging', kind));
    }

    fireEvent[sensor === 'mouse' ? 'pointerMove' : 'touchMove'](moveTarget, {
      ...mousePointer, clientX: 20, clientY: 150, touches: [touch(20, 150)],
    });
    expect(screen.getByRole('group', { name: 'Pages' })).toHaveAttribute('data-dragging', kind);
    expect(translate).toHaveBeenCalledWith('{name} is over {target}.', expect.anything());
    if (kind === 'item') {
      expect(screen.getByRole('link', { name: 'Inbox' }).closest('[data-part="group"]')).toHaveAttribute('data-handle', 'group:personal');
    }

    translate.mockClear();
    if (outsideMove) fireEvent[sensor === 'mouse' ? 'pointerMove' : 'touchMove'](moveTarget, {
      ...mousePointer, clientX: 500, clientY: 150, touches: [touch(500, 150)],
    });
    await act(async () => {
      fireEvent[sensor === 'mouse' ? 'pointerUp' : 'touchEnd'](moveTarget, {
        ...mousePointer, clientX: 500, clientY: 150, touches: [], changedTouches: [touch(500, 150)],
      });
    });

    expect(onOrderChange).not.toHaveBeenCalled();
    expect(translate).not.toHaveBeenCalledWith('Dropped {name}.', expect.anything());
    expect(container.querySelector('[aria-live="polite"]')).toBeEmptyDOMElement();
    expect(document.querySelector('[aria-live="assertive"]')).toBeEmptyDOMElement();
    expect(screen.getByRole('group', { name: 'Pages' })).not.toHaveAttribute('data-dragging');
    expect(Array.from(container.querySelectorAll('[data-handle]'), row => row.getAttribute('data-handle')))
      .toEqual(['group:work', 'item:inbox', 'item:tasks', 'group:personal', 'item:notes']);
  } finally {
    geometry.mockRestore();
  }
});

it('offers no move menu when it is turned off, and keeps keyboard moves', () => {
  const onOrderChange = vi.fn();
  render(<SortableGroups menu={false} order={sortable.emptySortableOrder()} label="Pages" onOrderChange={onOrderChange}>
    <SortableGroup id="work" label="Work" header={null}>
      <SortableItem id="inbox" label="Inbox"><a href="/inbox">Inbox</a></SortableItem>
      <SortableItem id="tasks" label="Tasks"><a href="/tasks">Tasks</a></SortableItem>
    </SortableGroup>
  </SortableGroups>);
  const item = screen.getByRole('link', { name: 'Inbox' });
  expect(screen.queryByRole('button', { name: /More options/ })).toBeNull();
  expect(item).toHaveAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown');
  expect(fireEvent.contextMenu(item)).toBe(true);
  fireEvent.keyDown(item, { key: 'F10', shiftKey: true });
  expect(screen.queryByRole('menu')).toBeNull();
  fireEvent.keyDown(item, { key: 'ArrowDown', altKey: true });
  expect(onOrderChange).toHaveBeenCalledOnce();
});

it('draws the host preview, inert and hidden, in place of the label', () => {
  render(<SortableGroups order={sortable.emptySortableOrder()} label="Pages" onOrderChange={vi.fn()}
    renderPreview={(target) => <span data-testid="custom-preview">{target.id}</span>}>
    <SortableGroup id="work" label="Work" header={null}>
      <SortableItem id="inbox" label="Inbox"><a href="/inbox">Inbox</a></SortableItem>
    </SortableGroup>
  </SortableGroups>);
  const link = screen.getByRole('link', { name: 'Inbox' });
  fireEvent.pointerDown(link, { ...mousePointer, clientX: 20, clientY: 45 });
  fireEvent.pointerMove(document, { ...mousePointer, clientX: 20, clientY: 60 });
  const preview = screen.getByTestId('custom-preview').parentElement!;
  expect(preview).toHaveTextContent('inbox');
  expect(preview).toHaveAttribute('aria-hidden', 'true');
  expect(preview).toHaveAttribute('inert');
  expect(preview.querySelector('[data-part="preview-label"]')).toBeNull();
  fireEvent.pointerUp(document, { ...mousePointer, clientX: 20, clientY: 60 });
});

it.each(['pointerUp', 'pointerCancel'] as const)('clears the preview after a captured %s', async (finish) => {
  const root = document.documentElement;
  const capture = vi.fn();
  Object.defineProperty(root, 'setPointerCapture', { configurable: true, value: capture });
  const onOrderChange = vi.fn();
  try {
    render(<SortableGroups order={sortable.emptySortableOrder()} label="Pages" onOrderChange={onOrderChange}
      renderPreview={() => <span data-testid="dragged-label">Inbox</span>}>
      <SortableGroup id="work" label="Work" header={null}>
        <SortableItem id="inbox" label="Inbox"><a href="/inbox">Inbox</a></SortableItem>
      </SortableGroup>
    </SortableGroups>);
    fireEvent.pointerDown(screen.getByRole('link', { name: 'Inbox' }), { ...mousePointer, clientX: 20, clientY: 45 });
    expect(capture).not.toHaveBeenCalled();
    fireEvent.pointerMove(document, { ...mousePointer, clientX: 20, clientY: 60 });
    expect(capture).toHaveBeenCalledExactlyOnceWith(mousePointer.pointerId);
    expect(screen.getByTestId('dragged-label')).toBeInTheDocument();

    await act(async () => {
      fireEvent[finish](root, { ...mousePointer, clientX: -20, clientY: -30 });
    });
    expect(screen.queryByTestId('dragged-label')).toBeNull();
    expect(screen.getByRole('group', { name: 'Pages' })).not.toHaveAttribute('data-dragging');
    expect(onOrderChange).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(root, 'setPointerCapture');
  }
});

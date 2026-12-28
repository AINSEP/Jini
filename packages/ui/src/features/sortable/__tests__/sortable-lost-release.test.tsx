/**
 * @file A mouse drag whose release never reaches the page. jsdom has no pointer capture, so the
 * capture events are fired by hand; `scripts/browser-checks/sortable` covers a real browser.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { emptySortableOrder } from '../index.js';
import { SortableGroup, SortableGroups, SortableItem } from '../react/index.js';
import { stubPointerEvent } from './pointer-event.js';

const held = { pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1 };
const root = document.documentElement;

beforeEach(() => {
  stubPointerEvent();
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: HTMLElement) {
    const rows: Record<string, [number, number]> = {
      'group:work': [0, 90], 'item:inbox': [30, 30], 'item:tasks': [60, 30],
      'group:personal': [100, 90], 'item:notes': [130, 30],
    };
    const [top, height] = rows[this.dataset['handle'] ?? ''] ?? [0, 0];
    return new DOMRect(0, top, 100, height);
  });
});
afterEach(async () => {
  // Ends a drag a failed test left behind; its document listeners would otherwise outlive it.
  await act(async () => { fireEvent.keyDown(document, { code: 'Escape' }); });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setup() {
  const onOrderChange = vi.fn();
  render(<SortableGroups order={emptySortableOrder()} label="Pages" onOrderChange={onOrderChange}>
    <SortableGroup id="work" label="Work" header={null}>
      <SortableItem id="inbox" label="Inbox"><a href="/inbox">Inbox</a></SortableItem>
      <SortableItem id="tasks" label="Tasks"><a href="/tasks">Tasks</a></SortableItem>
    </SortableGroup>
    <SortableGroup id="personal" label="Personal" header={null}>
      <SortableItem id="notes" label="Notes"><a href="/notes">Notes</a></SortableItem>
    </SortableGroup>
  </SortableGroups>);
  const link = screen.getByRole('link', { name: 'Inbox' });
  const list = screen.getByRole('group', { name: 'Pages' });
  const press = () => fireEvent.pointerDown(link, { ...held, clientX: 20, clientY: 45 });
  const move = async (init: PointerEventInit = {}) => act(async () => {
    fireEvent.pointerMove(document, { ...held, clientX: 20, clientY: 150, ...init });
  });
  const loseCapture = async (target: Element, init: PointerEventInit = {}) => act(async () => {
    fireEvent(target, new PointerEvent('lostpointercapture', { ...held, buttons: 0, bubbles: true, ...init }));
  });
  const drag = async () => {
    press();
    // The first move activates the drag; the second moves the row.
    await move({ clientY: 55 });
    await move();
    expect(list).toHaveAttribute('data-dragging', 'item');
  };
  const release = async () => act(async () => {
    fireEvent.pointerUp(document, { ...held, buttons: 0, clientX: 20, clientY: 150 });
  });
  return { onOrderChange, link, list, press, move, loseCapture, drag, release };
}

it('cancels the drag when pointer capture is lost before any release', async () => {
  const { onOrderChange, list, loseCapture, drag, release } = setup();
  await drag();
  await loseCapture(root);
  expect(list).not.toHaveAttribute('data-dragging');
  await release();
  expect(onOrderChange).not.toHaveBeenCalled();
});

it('cancels the drag on a move with no button held', async () => {
  const { onOrderChange, list, move, drag } = setup();
  await drag();
  await move({ buttons: 0 });
  expect(list).not.toHaveAttribute('data-dragging');
  expect(onOrderChange).not.toHaveBeenCalled();
});

it('never starts a drag from a press whose release was lost', async () => {
  const { list, press, move } = setup();
  press();
  await move({ buttons: 0 });
  expect(list).not.toHaveAttribute('data-dragging');
  await move();
  expect(list).not.toHaveAttribute('data-dragging');
});

it('drops when capture is lost after the release, as after every ordinary drop', async () => {
  const { onOrderChange, list, loseCapture, drag, release } = setup();
  await drag();
  await release();
  await loseCapture(root);
  await act(async () => { fireEvent.pointerMove(document, { ...held, buttons: 0 }); });
  expect(list).not.toHaveAttribute('data-dragging');
  expect(onOrderChange).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
    command: expect.objectContaining({ type: 'move-item', item: 'inbox', group: 'personal' }),
  });
});

it('keeps dragging when a row child or another pointer loses capture, or another pointer moves', async () => {
  const { list, link, move, loseCapture, drag, release, onOrderChange } = setup();
  await drag();
  // A child that captured the press loses it when the drag takes the capture, and the event bubbles.
  await loseCapture(link);
  await loseCapture(root, { pointerId: 2 });
  await move({ pointerId: 2, buttons: 0 });
  expect(list).toHaveAttribute('data-dragging', 'item');
  await release();
  expect(onOrderChange).toHaveBeenCalledOnce();
});

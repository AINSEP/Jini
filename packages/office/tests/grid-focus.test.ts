import { expect, it } from 'vitest';
import { followGridFocus } from '../src/spreadsheets/grid-focus.js';

function setup() {
  const inside = { id: 'font-size' };
  const calls: boolean[] = [];
  const container = Object.assign(new EventTarget(), { contains: (node: unknown) => node === inside });
  const send = (type: string, fields: object) => {
    const event = new Event(type);
    for (const [key, value] of Object.entries(fields)) Object.defineProperty(event, key, { value });
    container.dispatchEvent(event);
  };
  const focus = followGridFocus({ container: container as unknown as HTMLElement, cellEditorId: 'CELL',
    setAutoFocus: (enabled) => calls.push(enabled) });
  return { calls, focus, inside, send };
}

it('allows typing once the cell editor has focus, and not for other controls in the grid', () => {
  const { calls, inside, send } = setup();
  send('focusin', { target: inside });
  expect(calls).toEqual([]);
  send('focusin', { target: { id: '__editor_CELL' } });
  expect(calls).toEqual([true]);
});

it('stops the grid from taking focus back only when focus moves outside it', () => {
  const { calls, inside, send } = setup();
  send('focusout', { relatedTarget: inside });
  send('focusout', { relatedTarget: null });
  expect(calls).toEqual([]);
  send('focusout', { relatedTarget: { id: 'chat' } });
  expect(calls).toEqual([false]);
});

it('stops listening when the grid is disposed', () => {
  const { calls, focus, send } = setup();
  focus.dispose();
  send('focusin', { target: { id: '__editor_CELL' } });
  expect(calls).toEqual([]);
});

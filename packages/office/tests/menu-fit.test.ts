// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ToolMenu } from '../src/docs/editor/tool-primitives.js';

let root: Root;
let clip: HTMLDivElement;
let box: { left: number; width: number };
let panel: { left: number; right: number };

const rect = (left: number, right: number) => ({ left, right }) as DOMRect;
const shown = () => clip.querySelector<HTMLElement>('[data-menu-panel]')!;
const toggle = () => act(async () => clip.querySelector('button')!.click());

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // jsdom lays nothing out: the window is 1000 wide, and the clipping box and the panel are as given.
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1000);
  box = { left: 0, width: 660 };
  panel = { left: 562, right: 779 };
  clip = document.body.appendChild(document.createElement('div'));
  clip.style.overflowX = 'hidden';
  Object.defineProperty(clip, 'clientWidth', { get: () => box.width });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function measured(this: Element) {
    return this === clip ? rect(box.left, box.left + box.width) : rect(panel.left, panel.right);
  });
  root = createRoot(clip.appendChild(document.createElement('div')));
});

afterEach(async () => {
  await act(async () => root.unmount());
  clip.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const open = async () => {
  await act(async () => root.render(createElement(ToolMenu, { label: 'More tools', icon: null, children: 'Entry' })));
  await toggle();
};

it('moves an open menu inside the box that cuts it off, not only inside the window', async () => {
  await open();
  expect(shown().style.translate).toBe('-127px');
});

it('keeps the left edge visible when the menu is wider than the box', async () => {
  box = { left: 400, width: 100 };
  panel = { left: 300, right: 600 };
  await open();
  expect(shown().style.translate).toBe('108px');
});

it('places the menu again when the box changes size, and stops watching when it closes', async () => {
  let resized = () => {};
  const observed: Element[] = [];
  const disconnect = vi.fn();
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resized = callback; }
    observe(element: Element) { observed.push(element); }
    disconnect = disconnect;
  });
  await open();
  expect(observed).toEqual([clip]);
  box = { left: 0, width: 900 };
  act(() => resized());
  expect(shown().style.translate).toBe('');
  await toggle();
  expect(disconnect).toHaveBeenCalledOnce();
});

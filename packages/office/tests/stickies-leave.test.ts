import type { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { StickyBoardUi } from '../src/stickies/react/ports.js';
import { StickiesBoard } from '../src/stickies/react/StickiesBoard.js';
import type { StickyNote } from '../src/stickies/wire.js';

const { window } = await vi.hoisted(async () => {
  const { JSDOM: Dom } = await import('jsdom');
  const dom = new Dom('<!doctype html><body></body>', { url: 'https://example.test/' });
  // React reads the DOM globals when it is first imported.
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'Node', 'Element'] as const) {
    Object.defineProperty(globalThis, name, { value: name === 'window' ? dom.window : dom.window[name], configurable: true, writable: true });
  }
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  return { window: dom.window as unknown as JSDOM['window'] };
});

const note = { id: 'sticky', revision: 1, text: 'Buy milk', color: 'yellow', order: 0, pinned: false } as StickyNote;

async function typed() {
  const invoke = vi.fn(async (_id: string, input: { text: string }) => ({ ...note, text: input.text, revision: 2 }));
  const ui = {
    useT: () => (text: string) => text,
    IconButton: ({ label, icon: _icon, ...props }: { label: string; icon: string }) => createElement('button', { 'aria-label': label, ...props }),
    useNotesRead: () => ({ value: { items: [note], total: 1, desktopAvailable: false } }),
    useTaskAction: () => ({ run: () => {}, busy: false, error: '' }),
    describeFailure: String,
    invoke,
  } as unknown as StickyBoardUi;
  const host = window.document.body.appendChild(window.document.createElement('div'));
  const root = createRoot(host);
  await act(async () => root.render(createElement(StickiesBoard, { ui })));
  const box = host.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'Buy oat milk');
    box.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  const leave = async () => { await act(async () => root.unmount()); host.remove(); };
  return { invoke, host, leave };
}

const saved = ['stickies.update', { id: 'sticky', text: 'Buy oat milk', revision: 1 }];

it('saves typed text when the board unmounts without the tick', async () => {
  const { invoke, leave } = await typed();
  expect(invoke).not.toHaveBeenCalled();
  await leave();
  expect(invoke.mock.calls).toEqual([saved]);
});

it('saves typed text once when the page is left', async () => {
  const { invoke, leave } = await typed();
  await act(async () => { window.dispatchEvent(new window.Event('pagehide')); });
  await leave();
  expect(invoke.mock.calls).toEqual([saved]);
});

it('keeps discarded text unsaved', async () => {
  const { invoke, host, leave } = await typed();
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Discard unsaved changes"]')!.click());
  await leave();
  expect(invoke).not.toHaveBeenCalled();
});

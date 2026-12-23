import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { StickyBoardUi } from '../src/stickies/react/ports.js';
import { StickiesBoard } from '../src/stickies/react/StickiesBoard.js';
import type { StickyNote } from '../src/stickies/wire.js';

afterEach(() => vi.unstubAllGlobals());

it.each([false, true, undefined])('offers To-do conversion unless the host has no tasks (%s) and keeps draft controls', async (tasksAvailable) => {
  const { window } = new JSDOM('<main></main>');
  vi.stubGlobal('window', window);
  vi.stubGlobal('document', window.document);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const note = { id: 'sticky', revision: 1, text: 'Buy milk', color: 'yellow', order: 0, pinned: false } as StickyNote;
  const ui = {
    tasksAvailable,
    useT: () => (text: string) => text,
    IconButton: ({ label, icon: _icon, ...props }: { label: string; icon: string }) => createElement('button', { 'aria-label': label, ...props }),
    useNotesRead: () => ({ value: { items: [note], total: 1, desktopAvailable: false } }),
    useTaskAction: () => ({ run: () => {}, busy: false, error: '' }),
    draftControl: (control: string) => ({ 'data-control': control }),
    maxTextLength: 12,
    buttonClassNames: { create: 'host-primary', handle: 'host-handle' },
    describeFailure: String,
    invoke: vi.fn(),
  } as unknown as StickyBoardUi;
  const host = window.document.querySelector('main')!;
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(StickiesBoard, { ui })));
    expect(host.querySelector('button[aria-label="Convert sticky to To-do"]') !== null).toBe(tasksAvailable !== false);
    expect(host.querySelector('textarea')?.getAttribute('data-control')).toBe('text');
    expect(host.querySelector('textarea')?.getAttribute('maxlength')).toBe('12');
    expect(host.querySelector('button[aria-label="New sticky"]')?.className).toBe('jini-office-button is-primary host-primary');
    expect(host.querySelector('button[aria-label="Reorder sticky"]')?.className).toBe('jini-office-icon-button jini-office-sticky-handle host-handle');
  } finally {
    await act(async () => root.unmount());
    window.close();
  }
});

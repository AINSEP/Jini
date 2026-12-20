import { act, render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { CanvasScreen, CanvasSnapshot } from '../../contracts.js';
import { PrototypePlayer } from '../index.js';

it('pauses a timed cycle and cancels the pending timer when the board revision changes', () => {
  vi.useFakeTimers();
  const screen = (id: string): CanvasScreen => ({
    id, title: id, html: '<p>Offline preview</p>', x: 0, y: 0, width: 400, height: 600, viewportWidth: 400,
  });
  const board: CanvasSnapshot = {
    id: 'prototype', revision: 1, startScreenId: 'One', screens: [screen('One'), screen('Two')],
    hotspots: [
      { id: 'next', screenId: 'One', handle: 'first', action: 'navigate', targetId: 'Two', trigger: 'after-delay', delayMs: 100 },
      { id: 'loop', screenId: 'Two', handle: 'second', action: 'navigate', targetId: 'One', trigger: 'after-delay', delayMs: 100 },
    ],
    components: [], instances: [], items: [], drawing: [], tokens: [],
  };
  const notify = vi.fn();
  const measure = vi.fn(async () => []);
  const documents = { resolveDocument: ({ screen: value }: { screen: CanvasScreen }) => value.html };
  const player = (value: CanvasSnapshot) => <PrototypePlayer board={value} documents={documents} measure={measure} onError={notify} />;
  const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
  const { container, rerender, unmount } = render(player(board));
  const title = () => container.querySelector('iframe')?.title;
  try {
    tick(75);
    rerender(player({ ...board, revision: 2 }));
    tick(25);
    expect(title()).toBe('One');
    tick(75);
    expect(title()).toBe('Two');
    tick(100);
    expect(title()).toBe('Two');
    tick(1000);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      code: 'canvas.flow.cycle', message: 'Timed navigation returned to One. Playback paused. Details: canvas.flow.cycle',
    }));
    expect(measure).not.toHaveBeenCalled();
  } finally {
    unmount();
    vi.useRealTimers();
  }
});

import { describe, expect, it, vi } from 'vitest';

import {
  createWindowActionTools,
  openWindowDevTools,
  reloadWindow,
  resetWindowZoom,
  zoomInWindow,
  zoomOutWindow,
} from '../window-actions.js';

function fakeWindow({ level = 0, destroyed = false }: { level?: number; destroyed?: boolean } = {}) {
  let zoom = level;
  const webContents = {
    getZoomLevel: () => zoom,
    setZoomLevel: ({ level: next }: { level: number }) => { zoom = next; },
    reload: vi.fn(),
    openDevTools: vi.fn(),
  };
  return { isDestroyed: () => destroyed, webContents };
}

const policy = { authorize: () => 'allow' as const };
const invoke = (tools: ReturnType<typeof createWindowActionTools>, id: string) =>
  tools.find((tool) => tool.descriptor.id === id)!.handler({} as never);

describe('window actions', () => {
  it('zooms by half a level and resets', () => {
    const window = fakeWindow();
    expect(zoomInWindow({ window })).toEqual({ zoomLevel: 0.5 });
    expect(zoomOutWindow({ window })).toEqual({ zoomLevel: 0 });
    zoomOutWindow({ window });
    expect(resetWindowZoom({ window })).toEqual({ zoomLevel: 0 });
  });

  it('clamps to the default and the host limits', () => {
    expect(zoomInWindow({ window: fakeWindow({ level: 5 }) })).toEqual({ zoomLevel: 5 });
    expect(zoomOutWindow({ window: fakeWindow({ level: -5 }) })).toEqual({ zoomLevel: -5 });
    expect(zoomInWindow({ window: fakeWindow({ level: 1 }) }, { limits: { min: -1, max: 1.2 } })).toEqual({ zoomLevel: 1.2 });
  });

  it('refuses a missing or destroyed window', () => {
    expect(() => reloadWindow({ window: undefined })).toThrow('There is no open window');
    expect(() => zoomInWindow({ window: fakeWindow({ destroyed: true }) })).toThrow('There is no open window');
  });

  it('opens developer tools only when the host allows it', () => {
    const window = fakeWindow();
    expect(() => openWindowDevTools({ window })).toThrow('Developer tools are turned off');
    expect(window.webContents.openDevTools).not.toHaveBeenCalled();
    openWindowDevTools({ window }, { allowed: true });
    expect(window.webContents.openDevTools).toHaveBeenCalledOnce();
  });

  it('registers tools that act on the window current at call time', async () => {
    let window = fakeWindow();
    const tools = createWindowActionTools({ resolveWindow: () => window, policy });
    expect(tools.map((tool) => tool.descriptor.id)).toEqual(['window_zoom_in', 'window_zoom_out', 'window_zoom_reset', 'window_reload']);
    window = fakeWindow({ level: 1 });
    await expect(invoke(tools, 'window_zoom_in')).resolves.toEqual({ zoomLevel: 1.5 });
    await invoke(tools, 'window_reload');
    expect(window.webContents.reload).toHaveBeenCalledOnce();
  });

  it('adds the developer tools tool only when allowed', async () => {
    const window = fakeWindow();
    const tools = createWindowActionTools({ resolveWindow: () => window, policy }, { allowDevTools: true });
    await invoke(tools, 'window_open_dev_tools');
    expect(window.webContents.openDevTools).toHaveBeenCalledOnce();
  });
});

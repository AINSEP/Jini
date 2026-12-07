import { describe, expect, it, vi } from 'vitest';
import { captureDesktopScreenshot, type DesktopScreenshotSurface } from './page-screenshot.js';

function surface() {
  const image = { getSize: () => ({ width: 40, height: 20 }), toJPEG: () => Buffer.from([1, 2, 3]), resize: () => image };
  const capturePage = vi.fn(async () => image);
  const sendCommand = vi.fn(async (name: string) => name === 'Page.getLayoutMetrics'
    ? { cssContentSize: { width: 40, height: 20 } } : { data: 'AQID' });
  const debuggerPort = { isAttached: () => false, attach: vi.fn(), detach: vi.fn(), sendCommand };
  return {
    sender: { capturePage, debugger: debuggerPort } satisfies DesktopScreenshotSurface,
    decode: vi.fn(() => image), capturePage, debuggerPort,
  };
}

describe('desktop page screenshot', () => {
  it('captures a crop via native capturePage and returns bytes with native dimensions', async () => {
    const { sender, decode, capturePage } = surface();
    const rect = { x: 1, y: 2, width: 40, height: 20 };
    await expect(captureDesktopScreenshot({ sender, decode, input: { rect } })).resolves.toEqual({
      mime: 'image/jpeg', bytes: Uint8Array.of(1, 2, 3), width: 40, height: 20,
    });
    expect(capturePage).toHaveBeenCalledWith(rect);
  });

  it('refuses invalid crop coordinates before calling the capture API', async () => {
    const { sender, decode, capturePage } = surface();
    await expect(captureDesktopScreenshot({ sender, decode, input: { rect: { x: -1, y: 2, width: 40, height: 20 } } }))
      .rejects.toThrow(/rectangle/);
    expect(capturePage).not.toHaveBeenCalled();
  });

  it('captures beyond the viewport without resizing or scrolling and detaches its debugger', async () => {
    const { sender, decode, capturePage, debuggerPort } = surface();
    await captureDesktopScreenshot({ sender, decode, input: { fullPage: true } });
    expect(capturePage).not.toHaveBeenCalled();
    expect(debuggerPort.sendCommand).toHaveBeenCalledWith('Page.captureScreenshot', expect.objectContaining({
      captureBeyondViewport: true, clip: { x: 0, y: 0, width: 40, height: 20, scale: 1 },
    }));
    expect(debuggerPort.detach).toHaveBeenCalledOnce();
  });
});

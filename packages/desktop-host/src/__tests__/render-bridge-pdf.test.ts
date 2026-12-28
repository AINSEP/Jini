import { describe, expect, it, vi } from 'vitest';
import { renderBridgeFromEnv, RENDER_BRIDGE_TOKEN_ENV, RENDER_BRIDGE_URL_ENV, startRenderBridge } from '../render-bridge.js';

const capture = { captureUrl: vi.fn() };

describe('private desktop PDF transport', () => {
  it('requires the bearer capability, rejects browser origins, and returns native PDF bytes', async () => {
    const pdf = new Uint8Array([37, 80, 68, 70, 45, 0, 255]);
    const renderPdf = vi.fn(async () => pdf);
    const bridge = await startRenderBridge({ capture, renderPdf });
    const url = bridge.env[RENDER_BRIDGE_URL_ENV] + '/pdf';
    const body = JSON.stringify({ html: '<p>Slide</p>' });
    const headers = { Authorization: `Bearer ${bridge.env[RENDER_BRIDGE_TOKEN_ENV]}` };
    try {
      expect((await fetch(url, { method: 'POST', body })).status).toBe(403);
      expect((await fetch(url, { method: 'POST', headers: { ...headers, Origin: 'http://localhost' }, body })).status).toBe(403);
      expect((await fetch(url, { method: 'POST', headers, body: '{"html":null}' })).status).toBe(400);
      expect(renderPdf).not.toHaveBeenCalled();
      const client = renderBridgeFromEnv({ env: bridge.env })!;
      await expect(client.renderPdf!({ html: '<p>Slide</p>' })).resolves.toEqual(Buffer.from(pdf));
      expect(renderPdf).toHaveBeenCalledExactlyOnceWith({ html: '<p>Slide</p>' }, { signal: expect.any(AbortSignal) });
      expect(capture.captureUrl).not.toHaveBeenCalled();
    } finally {
      bridge.close();
    }
  });

  it('does not advertise a native printer when the desktop omitted it', async () => {
    const bridge = await startRenderBridge({ capture });
    try {
      expect(renderBridgeFromEnv({ env: bridge.env })!.renderPdf).toBeUndefined();
    } finally {
      bridge.close();
    }
  });
});

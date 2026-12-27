import { afterEach, expect, it, vi } from 'vitest';
import { createFrontendSessionBridge } from '../index.js';

afterEach(() => { vi.unstubAllGlobals(); });

it('sends the previous tab proof on reload and keeps the replacement out of the URL', async () => {
  const events = new EventTarget();
  const getItem = vi.fn(() => 'previous-token');
  const setItem = vi.fn();
  const removeItem = vi.fn();
  const getEntriesByType = vi.fn(() => [{ type: 'reload' }]);
  const browser = Object.assign(new EventTarget(), {
    sessionStorage: { getItem, setItem, removeItem }, performance: { getEntriesByType },
  });
  vi.stubGlobal('window', browser);
  const openStream = vi.fn((_request: { url: string; headers?: Record<string, string> }) => ({
    addEventListener: events.addEventListener.bind(events) as EventSource['addEventListener'], close() {},
  }));
  const args = { baseUrl: '', headers: () => ({ 'x-tab': 'tab-id' }), openStream };
  const reloaded = createFrontendSessionBridge(args);
  expect(openStream).toHaveBeenLastCalledWith({
    url: expect.stringContaining('/api/frontend-sessions/stream?'),
    headers: { 'x-tab': 'tab-id', 'x-frontend-bind-token': 'previous-token' },
  });
  expect(openStream.mock.calls[0]?.[0].url).not.toContain('previous-token');
  events.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'attached', sessionId: 's', bindToken: 'replacement' }) }));
  await reloaded.ready;
  expect(removeItem).toHaveBeenCalledExactlyOnceWith('frontend-session:/api/frontend-sessions');
  expect(setItem).not.toHaveBeenCalled();
  browser.dispatchEvent(new Event('pagehide'));
  expect(setItem).toHaveBeenCalledExactlyOnceWith('frontend-session:/api/frontend-sessions', 'replacement');
  reloaded.close();

  getEntriesByType.mockReturnValue([{ type: 'navigate' }]);
  const newTab = createFrontendSessionBridge(args);
  expect(openStream).toHaveBeenLastCalledWith({ url: expect.stringContaining('/stream?'), headers: { 'x-tab': 'tab-id' } });
  expect(getItem).toHaveBeenCalledOnce();
  newTab.close();
});

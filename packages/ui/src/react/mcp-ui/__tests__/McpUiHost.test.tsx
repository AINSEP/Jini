/**
 * `McpUiHost` after the `@mcp-ui/client` swap (see `useMcpUiHost.ts`'s module doc). Exercises the
 * REAL, unmocked `AppRenderer` from `@mcp-ui/client` — same rigor as the PoC that validated the
 * package before this swap: real DOM assertions, not "no exceptions".
 *
 * What jsdom genuinely cannot prove (a real sandbox-proxy page loading over the network and posting
 * back `ui/notifications/sandbox-proxy-ready`) is NOT faked here. Those tests assert on what
 * `AppRenderer` does synchronously and unconditionally on mount — real, unmocked behavior — same
 * boundary the PoC drew. The handshake-dependent behaviors (ready state, size-driven height, tool
 * calls) are covered in `useMcpUiHost.test.tsx` by invoking the REAL callback functions
 * `AppRenderer` would call, directly — see that file's own header for why that is still a genuine
 * exercise of this package's own adapter code, not a stub.
 */
// Preload the real SDK in this DOM suite so cold-run transforms do not consume its test timeout.
import '@mcp-ui/client';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpUiHost } from '../McpUiHost.js';
import { useMcpUiRenderer } from '../useMcpUiRenderer.js';

const SANDBOX_URL = new URL('https://sandbox.example.test/sandbox_proxy.html');

describe('McpUiHost', () => {
  it('mounts AppRenderer, which creates a real sandboxed iframe pointed at the configured sandbox proxy URL', async () => {
    const { container } = render(<McpUiHost title="A view" html="<p>hi</p>" sandboxProxyUrl={SANDBOX_URL} />);
    await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull());
    const iframe = container.querySelector('iframe')!;
    expect(iframe.src).toBe(SANDBOX_URL.href);
    // AppRenderer's own hardcoded default (verified against the installed @mcp-ui/client bundle) —
    // this package no longer controls the sandbox attribute value directly, unlike the old srcdoc
    // implementation's MCP_UI_VIEW_SANDBOX constant.
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts allow-same-origin allow-forms');
    // Never a srcdoc document anymore — the View reaches the DOM only via the sandbox proxy relay.
    expect(iframe.hasAttribute('srcdoc')).toBe(false);
  });

  it('answers the mounted view’s teardown notification once and ignores other sources and requests', async () => {
    const { container } = render(<McpUiHost title="A view" html="<p>hi</p>" sandboxProxyUrl={SANDBOX_URL} />);
    await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull());
    const frameWindow = container.querySelector('iframe')!.contentWindow!;
    const posted = vi.spyOn(frameWindow, 'postMessage');
    // Supply the proxy and view messages while letting the real renderer run the protocol.
    const deliver = (data: Record<string, unknown>, source = frameWindow) => act(async () => {
      window.dispatchEvent(new MessageEvent('message', { source, origin: SANDBOX_URL.origin, data: { jsonrpc: '2.0', ...data } }));
    });
    await deliver({ method: 'ui/notifications/sandbox-proxy-ready', params: {} });
    await waitFor(() => expect(posted).toHaveBeenCalledWith(expect.objectContaining({ method: 'ui/notifications/sandbox-resource-ready' }), '*'));
    await deliver({ method: 'ui/initialize', id: 'initialize', params: {
      protocolVersion: '2026-01-26', appInfo: { name: 'Test view', version: '1' }, appCapabilities: {},
    } });
    await deliver({ method: 'ui/notifications/initialized' });
    await deliver({ method: 'ui/notifications/size-changed', params: { width: 240, height: 120 } });

    const host = container.querySelector('[data-mcpui-host]')!;
    expect(host.getAttribute('data-mcpui-state')).toBe('ready');
    const notice = { method: 'ui/notifications/request-teardown' };
    await deliver(notice, window);
    await deliver({ ...notice, id: 'unexpected-request' });
    expect(host.getAttribute('data-mcpui-state')).toBe('ready');

    await deliver(notice);
    await deliver(notice);
    const requests = posted.mock.calls.map(([message]) => message).filter(message => message.method === 'ui/resource-teardown');
    for (const { id } of requests) await deliver({ id, result: {} });
    expect(requests).toEqual([{ jsonrpc: '2.0', id: expect.any(Number), method: 'ui/resource-teardown', params: {} }]);
    expect(host.getAttribute('data-mcpui-state')).toBe('torn-down');
  });

  it('shows the words of a view that cannot load, in a box that can scroll', async () => {
    const load = vi.fn(() => Promise.reject(new Error('Unavailable')));
    const useRenderer = () => useMcpUiRenderer(load);
    const { container } = render(<McpUiHost title="A view" sandboxProxyUrl={SANDBOX_URL} useMcpUiRendererHook={useRenderer}
      html="<h1>Pick a theme</h1><ul><li>Light</li><li>Dark</li></ul><p hidden>secret</p><script>run()</script>" maxHeight={300} />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Pick a themeLightDark');
    expect(alert.textContent).not.toMatch(/secret|run\(\)/);
    const host = container.querySelector<HTMLElement>('[data-mcpui-host]')!;
    expect(host.style.height).toBe('');
    expect(host.style.maxHeight).toBe('300px');
    expect(host.style.overflow).toBe('auto');
  });

  it('lets a failed client import be retried before starting the view handshake', async () => {
    const load = vi.fn(() => import('@mcp-ui/client')).mockRejectedValueOnce(new Error('Unavailable'));
    const useRenderer = () => useMcpUiRenderer(load);
    const onEvent = vi.fn();
    const view = <McpUiHost title="A view" html="<p>hi</p>" sandboxProxyUrl={SANDBOX_URL}
      useMcpUiRendererHook={useRenderer} onEvent={onEvent} initializedTimeoutMs={0} />;
    expect(load).not.toHaveBeenCalled();
    const { container } = render(view);
    expect(screen.getByRole('status').textContent).toBe('Loading…');
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Could not load this view.');
    expect(alert.textContent).toContain('Unavailable');
    expect(alert.textContent).not.toContain('reload the page');
    // The alert is on the page before the effect that reports it has run.
    await waitFor(() => expect(onEvent.mock.calls)
      .toEqual([[{ direction: 'rejected', note: 'The view renderer failed to load: Unavailable' }]]));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull());
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('ends a load that never finishes and tells the host it timed out', async () => {
    const load = vi.fn(() => new Promise<never>(() => {}));
    const useRenderer: typeof useMcpUiRenderer = (_load, options) => useMcpUiRenderer(load, options);
    const onEvent = vi.fn();
    render(<McpUiHost title="A view" html="<p>hi</p>" sandboxProxyUrl={SANDBOX_URL}
      useMcpUiRendererHook={useRenderer} onEvent={onEvent} initializedTimeoutMs={10} />);
    expect((await screen.findByRole('alert')).textContent).toContain('Loading took too long.');
    // The alert is on the page before the effect that reports it has run.
    await waitFor(() => expect(onEvent.mock.calls)
      .toEqual([[{ direction: 'timeout', note: 'The view renderer failed to load: No response within 10ms' }]]));
  });

  it.each([Infinity, Number.NaN, 2_147_483_648])('sets no load limit when the limit is %s', async (timeoutMs) => {
    vi.useFakeTimers();
    try {
      const load = () => new Promise<never>(() => {});
      const { result } = renderHook(() => useMcpUiRenderer(load, { timeoutMs }));
      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(result.current.state.status).toBe('loading');
    } finally {
      vi.useRealTimers();
    }
  });

  it('says to reload the page once a retry has failed too', async () => {
    const load = vi.fn(() => Promise.reject(new Error('Unavailable')));
    const useRenderer = () => useMcpUiRenderer(load);
    render(<McpUiHost title="A view" html="<p>hi</p>" sandboxProxyUrl={SANDBOX_URL} useMcpUiRendererHook={useRenderer} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('If it keeps failing, reload the page.'));
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('starts ready, with no loading message, once the renderer has been loaded', async () => {
    const load = vi.fn(() => import('@mcp-ui/client'));
    const useRenderer = () => useMcpUiRenderer(load);
    const view = <McpUiHost title="A view" html="<p>hi</p>" sandboxProxyUrl={SANDBOX_URL} useMcpUiRendererHook={useRenderer} />;
    const first = render(view);
    await waitFor(() => expect(first.container.querySelector('iframe')).not.toBeNull());
    first.unmount();

    const second = render(view);
    expect(screen.queryByRole('status')).toBeNull();
    await waitFor(() => expect(second.container.querySelector('iframe')).not.toBeNull());
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('labels the wrapper with the given title and forwards className, and exposes the host state as a data attribute', () => {
    const { container } = render(
      <McpUiHost title="A view" html="<p>hi</p>" sandboxProxyUrl={SANDBOX_URL} className="chat-card" />,
    );
    const wrapper = container.querySelector('[data-mcpui-host]')!;
    expect(wrapper.getAttribute('aria-label')).toBe('A view');
    expect(wrapper.className).toBe('chat-card');
    // Nothing has driven a handshake yet in this synchronous assertion — real starting state.
    expect(wrapper.getAttribute('data-mcpui-state')).toBe('awaiting-ready');
  });

  it('starts at the default initial height before any size report', () => {
    const { container } = render(<McpUiHost title="A view" html="<p>hi</p>" sandboxProxyUrl={SANDBOX_URL} />);
    const wrapper = container.querySelector('[data-mcpui-host]') as HTMLElement;
    expect(wrapper.style.height).toBe('220px');
  });

  it('pins the frame to the normal color scheme so a dark host does not paint an opaque white canvas around the View', () => {
    const { container } = render(<McpUiHost title="A view" html="<p>hi</p>" sandboxProxyUrl={SANDBOX_URL} />);
    const wrapper = container.querySelector('[data-mcpui-host]') as HTMLElement;
    expect(wrapper.style.colorScheme).toBe('normal');
  });

  it('uses the supplied fixed height when autoResize is off', () => {
    const { container } = render(
      <McpUiHost title="A view" html="<p>hi</p>" sandboxProxyUrl={SANDBOX_URL} autoResize={false} initialHeight={140} />,
    );
    const wrapper = container.querySelector('[data-mcpui-host]') as HTMLElement;
    expect(wrapper.style.height).toBe('140px');
  });

  it('threads the html prop straight through to AppRenderer, keyed by sessionKey so a changed document forces a fresh session', async () => {
    const { container, rerender } = render(
      <McpUiHost title="A view" html="<p>one</p>" sandboxProxyUrl={SANDBOX_URL} sessionKey="a" />,
    );
    await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull());
    const firstIframe = container.querySelector('iframe')!;

    rerender(<McpUiHost title="A view" html="<p>two</p>" sandboxProxyUrl={SANDBOX_URL} sessionKey="b" />);
    await waitFor(() => expect(container.querySelector('iframe')).not.toBe(firstIframe));
  });

  it('keys off the html itself when no session key is given, so an identical re-render does not remount', async () => {
    const { container, rerender } = render(<McpUiHost title="A view" html="<p>one</p>" sandboxProxyUrl={SANDBOX_URL} />);
    await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull());
    const firstIframe = container.querySelector('iframe')!;

    rerender(<McpUiHost title="A view" html="<p>one</p>" sandboxProxyUrl={SANDBOX_URL} />);
    expect(container.querySelector('iframe')).toBe(firstIframe);

    rerender(<McpUiHost title="A view" html="<p>changed</p>" sandboxProxyUrl={SANDBOX_URL} />);
    await waitFor(() => expect(container.querySelector('iframe')).not.toBe(firstIframe));
  });

  describe('host theme', () => {
    const SURFACE = '<style>:root { --jini-mcpui-accent: #363636; }</style><p>card</p>';
    let primary = '#a85a38';
    afterEach(() => {
      vi.restoreAllMocks();
      document.documentElement.removeAttribute('style');
    });
    const stubHostTheme = () => {
      const real = window.getComputedStyle.bind(window);
      vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
        const computed = real(element);
        return { ...computed, getPropertyValue: (name: string) => (name === '--jini-primary' ? primary : computed.getPropertyValue(name)) } as CSSStyleDeclaration;
      });
    };

    it("re-mounts a Jini surface with the host's new theme when the host switches it", async () => {
      stubHostTheme();
      const { container } = render(<McpUiHost title="A view" html={SURFACE} sandboxProxyUrl={SANDBOX_URL} sessionKey="s" />);
      await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull());
      const firstIframe = container.querySelector('iframe')!;

      primary = '#0055ff';
      await act(async () => {
        document.documentElement.style.setProperty('--jini-theme-light-primary', primary);
      });
      await waitFor(() => expect(container.querySelector('iframe')).not.toBe(firstIframe));
    });

    it('leaves a third-party View mounted when the host theme changes, since its document is not rewritten', async () => {
      stubHostTheme();
      const { container } = render(<McpUiHost title="A view" html="<p>third party</p>" sandboxProxyUrl={SANDBOX_URL} />);
      await waitFor(() => expect(container.querySelector('iframe')).not.toBeNull());
      const firstIframe = container.querySelector('iframe')!;

      primary = '#00aa88';
      await act(async () => {
        document.documentElement.style.setProperty('--jini-theme-light-primary', primary);
      });
      expect(container.querySelector('iframe')).toBe(firstIframe);
    });
  });
});

  it('uses the supplied initial height before a size report', () => {
    const { container } = render(
      <McpUiHost title="A view" html="<p>hi</p>" sandboxProxyUrl={SANDBOX_URL} initialHeight={140} />,
    );
    const wrapper = container.querySelector('[data-mcpui-host]') as HTMLElement;
    expect(wrapper.style.height).toBe('140px');
  });

/**
 * `useMcpUiHost` after the `@mcp-ui/client` swap — see that module's own doc for what changed.
 *
 * `AppRenderer` (the real, unmocked package this hook now sits on top of) owns the actual iframe
 * creation and the sandbox-proxy handshake internally — that machinery is `@mcp-ui/client`'s own
 * tested responsibility, exercised end to end (real card, real iframe, real sandbox attributes) in
 * `McpUiHost.test.tsx` and, live in a real browser, in this session's Playwright verification (see
 * final report). What THIS file verifies is this package's own adapter code: the functions built
 * here to hand to `AppRenderer` as `onCallTool`/`onOpenLink`/`onSizeChanged`/`onError` props.
 *
 * A harness renders `useMcpUiHost` and exposes `rendererProps` so a test can invoke those functions
 * DIRECTLY, exactly as `AppRenderer` would call them once its own real handshake completes. That is
 * still a genuine exercise of real, unmocked code — every function under test here is the actual
 * production closure this package builds and hands to the real library, not a test double.
 */
import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useMcpUiHost, type McpUiHostOptions, type McpUiHostEvent } from '../useMcpUiHost.js';
import { AppBridge, type AppRendererProps } from '@mcp-ui/client';

const SANDBOX_URL = new URL('https://sandbox.example.test/sandbox_proxy.html');

/** Captures the live `rendererProps`/state from the most recent render, for the test to drive directly. */
let latest: {
  rendererProps: AppRendererProps;
  state: string;
  size: { width: number; height: number } | null;
  requestTeardown: () => void;
  teardownAcknowledged: boolean | null;
} | null = null;

function Harness(props: McpUiHostOptions) {
  const host = useMcpUiHost(props);
  latest = host;
  return null;
}

function renderHarness(props: McpUiHostOptions) {
  const utils = render(<Harness {...props} />);
  return { ...utils, current: () => latest! };
}

afterEach(() => {
  latest = null;
  vi.useRealTimers();
});

describe('useMcpUiHost — rendererProps construction', () => {
  it('passes html and the sandbox proxy url straight through', () => {
    renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL });
    const props = latest!.rendererProps;
    expect(props.html).toBe('<p>hi</p>');
    expect(props.sandbox.url).toBe(SANDBOX_URL);
  });

  it('defaults toolName when omitted, and forwards it when given', () => {
    renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL });
    expect(latest!.rendererProps.toolName).toBe('mcp-ui-surface');

    renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL, toolName: 'content_post_delete' });
    expect(latest!.rendererProps.toolName).toBe('content_post_delete');
  });

  it('forwards hostInfo and hostContext only when given', () => {
    renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL });
    expect(latest!.rendererProps.hostInfo).toBeUndefined();
    expect(latest!.rendererProps.hostContext).toBeUndefined();

    renderHarness({
      html: '<p>hi</p>',
      sandboxProxyUrl: SANDBOX_URL,
      hostInfo: { name: 'jini', version: '1' },
      hostContext: { theme: 'light' },
    });
    expect(latest!.rendererProps.hostInfo).toEqual({ name: 'jini', version: '1' });
    expect(latest!.rendererProps.hostContext).toEqual({ theme: 'light' });
  });

  it('passes view input, result, and updated context to the same renderer session', () => {
    const onMessage = vi.fn(async () => ({}));
    const props = { html: '<p>view</p>', sandboxProxyUrl: SANDBOX_URL, onMessage, toolInput: { unit: 'C' } };
    const { current, rerender } = renderHarness({ ...props, hostContext: { theme: 'light' } });
    const first = current().rendererProps;
    expect(first.toolInput).toEqual({ unit: 'C' });
    expect(first.onMessage).toBe(onMessage);
    const toolResult = { content: [{ type: 'text' as const, text: 'Ready' }] };
    rerender(<Harness {...props} hostContext={{ theme: 'dark' }} toolResult={toolResult} />);
    const next = current().rendererProps;
    expect(next.hostContext).toEqual({ theme: 'dark' });
    expect(next.toolResult).toEqual(toolResult);
    expect(next.onCallTool).toBe(first.onCallTool);
  });
});

describe('useMcpUiHost — state, keyed off the real onSizeChanged callback AppRenderer would call', () => {
  it('starts awaiting-ready, then becomes ready on the first size report — every surface this package builds reports size immediately after its own handshake completes (surfaces/bridge.ts), which is what this inference relies on', () => {
    const { current } = renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL });
    expect(current().state).toBe('awaiting-ready');

    act(() => current().rendererProps.onSizeChanged!({ width: 300, height: 410 }));
    expect(current().state).toBe('ready');
    expect(current().size).toEqual({ width: 300, height: 410 });
  });

  it('forwards the reported size to the caller-supplied onSizeChanged, defaulting missing dimensions to 0', () => {
    const onSizeChanged = vi.fn();
    const { current } = renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL, onSizeChanged });

    act(() => current().rendererProps.onSizeChanged!({ width: 300 }));
    expect(onSizeChanged).toHaveBeenCalledWith({ width: 300, height: 0 });
  });

  it('becomes errored on the real onError callback, before any size report', () => {
    const { current } = renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL });
    act(() => current().rendererProps.onError!(new Error('sandbox proxy failed to load')));
    expect(current().state).toBe('errored');
  });

  it('times out if no size report arrives within initializedTimeoutMs', () => {
    vi.useFakeTimers();
    const { current } = renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL, initializedTimeoutMs: 50 });
    expect(current().state).toBe('awaiting-ready');
    act(() => vi.advanceTimersByTime(50));
    expect(current().state).toBe('timed-out');
  });

  it.each([Infinity, Number.NaN, 2_147_483_648])('sets no handshake limit when initializedTimeoutMs is %s', (initializedTimeoutMs) => {
    vi.useFakeTimers();
    const { current } = renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL, initializedTimeoutMs });
    act(() => vi.advanceTimersByTime(60_000));
    expect(current().state).toBe('awaiting-ready');
  });

  it('keeps a limit of exactly the timer maximum', () => {
    vi.useFakeTimers();
    const { current } = renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL, initializedTimeoutMs: 2_147_483_647 });
    act(() => vi.advanceTimersByTime(2_147_483_646));
    expect(current().state).toBe('awaiting-ready');
    act(() => vi.advanceTimersByTime(1));
    expect(current().state).toBe('timed-out');
  });

  it('does not time out once the handshake has already settled ready', () => {
    vi.useFakeTimers();
    const { current } = renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL, initializedTimeoutMs: 50 });
    act(() => current().rendererProps.onSizeChanged!({ width: 1, height: 1 }));
    expect(current().state).toBe('ready');
    act(() => vi.advanceTimersByTime(50));
    expect(current().state).toBe('ready');
  });

  it('resets to awaiting-ready and re-arms the watchdog when the session key changes', () => {
    vi.useFakeTimers();
    const { current, rerender } = renderHarness({
      html: '<p>one</p>',
      sandboxProxyUrl: SANDBOX_URL,
      sessionKey: 'a',
      initializedTimeoutMs: 50,
    });
    act(() => current().rendererProps.onSizeChanged!({ width: 1, height: 1 }));
    expect(current().state).toBe('ready');

    rerender(<Harness html="<p>two</p>" sandboxProxyUrl={SANDBOX_URL} sessionKey="b" initializedTimeoutMs={50} />);
    expect(current().state).toBe('awaiting-ready');
    act(() => vi.advanceTimersByTime(50));
    expect(current().state).toBe('timed-out');
  });
});

describe('useMcpUiHost — onCallTool (rendererProps.onCallTool, the real function handed to AppRenderer)', () => {
  const extra = {} as Parameters<NonNullable<AppRendererProps['onCallTool']>>[1];

  it('forwards {name, arguments} to onToolCall and returns its resolved value, passed through unvalidated (verified against the MCP SDK — see this hook module doc)', async () => {
    const onToolCall = vi.fn().mockResolvedValue({ delivered: true });
    const { current } = renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL, onToolCall });

    const result = await current().rendererProps.onCallTool!({ name: 'content_post_delete', arguments: { postId: '1' } }, extra);

    expect(onToolCall).toHaveBeenCalledWith({ name: 'content_post_delete', arguments: { postId: '1' } });
    expect(result).toEqual({ delivered: true });
  });

  it('defaults missing arguments to {}', async () => {
    const onToolCall = vi.fn().mockResolvedValue({});
    const { current } = renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL, onToolCall });

    await current().rendererProps.onCallTool!({ name: 'noop' }, extra);
    expect(onToolCall).toHaveBeenCalledWith({ name: 'noop', arguments: {} });
  });

  it('rejects with the handler error when onToolCall rejects, so AppBridge relays it to the View as a JSON-RPC error', async () => {
    const onToolCall = vi.fn().mockRejectedValue(new Error('confirmation expired'));
    const { current } = renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL, onToolCall });

    await expect(current().rendererProps.onCallTool!({ name: 'content_post_delete', arguments: {} }, extra)).rejects.toThrow(
      'confirmation expired',
    );
  });

  it('reaches the View with the handler error’s data as the JSON-RPC error data, through the real AppBridge AppRenderer uses', async () => {
    // The hop a dead dialog depends on: createMcpUiToolCaller puts the server's code on error.data,
    // and only the MCP SDK's Protocol (not this hook) turns that into the wire error the View reads.
    const onToolCall = vi.fn().mockRejectedValue(
      Object.assign(new Error('that dialog is no longer waiting for an answer'), { data: { code: 'SURFACE_NOT_PENDING' } }),
    );
    const { current } = renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL, onToolCall });

    const bridge = new AppBridge(null, { name: 'test-host', version: '1' }, {});
    bridge.oncalltool = current().rendererProps.onCallTool!;
    const sent: unknown[] = [];
    const transport = {
      onmessage: undefined as ((message: unknown) => void) | undefined,
      start: async () => {},
      close: async () => {},
      send: async (message: unknown) => {
        sent.push(message);
      },
    };
    await bridge.connect(transport as unknown as Parameters<typeof bridge.connect>[0]);
    transport.onmessage!({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'ask_choice', arguments: {} } });

    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      jsonrpc: '2.0',
      id: 7,
      error: { code: -32603, message: 'that dialog is no longer waiting for an answer', data: { code: 'SURFACE_NOT_PENDING' } },
    });
    await bridge.close();
  });

  it('throws when no onToolCall handler is supplied, matching the old host refusing every tools/call', async () => {
    const { current } = renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL });
    await expect(current().rendererProps.onCallTool!({ name: 'anything', arguments: {} }, extra)).rejects.toThrow(
      'This host executes no tools.',
    );
  });
});

describe('useMcpUiHost — onOpenLink', () => {
  const extra = {} as Parameters<NonNullable<AppRendererProps['onOpenLink']>>[1];

  it('invokes the given handler with the url and returns success', async () => {
    const onOpenLink = vi.fn();
    const { current } = renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL, onOpenLink });

    const result = await current().rendererProps.onOpenLink!({ url: 'https://example.test' }, extra);
    expect(onOpenLink).toHaveBeenCalledWith('https://example.test');
    expect(result).toEqual({});
  });

  it('relays a throwing open handler as a JSON-RPC error through the real AppBridge', async () => {
    const onOpenLink = vi.fn(() => { throw new Error('Could not open the link.'); });
    const { current } = renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL, onOpenLink });
    const bridge = new AppBridge(null, { name: 'test-host', version: '1' }, {});
    bridge.onopenlink = current().rendererProps.onOpenLink!;
    const sent: unknown[] = [];
    const transport = {
      onmessage: undefined as ((message: unknown) => void) | undefined,
      start: async () => {},
      close: async () => {},
      send: async (message: unknown) => { sent.push(message); },
    };
    await bridge.connect(transport as unknown as Parameters<typeof bridge.connect>[0]);
    try {
      transport.onmessage!({ jsonrpc: '2.0', id: 8, method: 'ui/open-link', params: { url: 'http://listener.test/sign-in' } });
      await vi.waitFor(() => expect(sent).toHaveLength(1));
      expect(onOpenLink).toHaveBeenCalledWith('http://listener.test/sign-in');
      expect(sent[0]).toEqual({ jsonrpc: '2.0', id: 8, error: { code: -32603, message: 'Could not open the link.' } });
    } finally {
      await bridge.close();
    }
  });

  it('refuses (isError: true) when no handler is supplied', async () => {
    const { current } = renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL });
    const result = await current().rendererProps.onOpenLink!({ url: 'https://example.test' }, extra);
    expect(result).toEqual({ isError: true });
  });
});

describe('useMcpUiHost — onEvent observability, teardown', () => {
  it('emits an event for every meaningful moment: ready, tool-call resolve/reject, open-link refuse', async () => {
    const onEvent = vi.fn();
    const extra = {} as Parameters<NonNullable<AppRendererProps['onCallTool']>>[1];
    const { current } = renderHarness({
      html: '<p>hi</p>',
      sandboxProxyUrl: SANDBOX_URL,
      onEvent,
      onToolCall: () => Promise.resolve({}),
    });

    act(() => current().rendererProps.onSizeChanged!({ width: 1, height: 1 }));
    await current().rendererProps.onCallTool!({ name: 't', arguments: {} }, extra);
    await current().rendererProps.onOpenLink!({ url: 'https://example.test' }, extra);

    const notes = (onEvent.mock.calls as [McpUiHostEvent][]).map(([event]) => event.note);
    expect(notes.some((note) => note.includes('handshake'))).toBe(true);
    expect(notes.some((note) => note.includes('resolved'))).toBe(true);
    expect(notes.some((note) => note.includes('refused'))).toBe(true);
  });

  it('requestTeardown is a no-op before ready, and moves state to torn-down once ready', () => {
    const { current } = renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL });

    act(() => current().requestTeardown());
    expect(current().state).toBe('awaiting-ready');

    act(() => current().rendererProps.onSizeChanged!({ width: 1, height: 1 }));
    act(() => current().requestTeardown());
    expect(current().state).toBe('torn-down');
    // See useMcpUiHost.ts's module doc: @mcp-ui/client exposes no acknowledgement signal anymore.
    expect(current().teardownAcknowledged).toBeNull();
  });

  it('asks the mounted renderer to tear its resource down once ready', () => {
    const { current } = renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL });
    const teardownResource = vi.fn();
    // Stands in for the AppRenderer instance React would attach through `ref={rendererRef}`.
    (current() as unknown as { rendererRef: { current: unknown } }).rendererRef.current = { teardownResource };
    act(() => current().rendererProps.onSizeChanged!({ width: 1, height: 1 }));
    act(() => current().requestTeardown());
    expect(teardownResource).toHaveBeenCalledTimes(1);
  });

  it('reports a non-Error renderer failure by its string form and defaults a missing width to 0', () => {
    const onEvent = vi.fn();
    const onSizeChanged = vi.fn();
    const { current } = renderHarness({ html: '<p>hi</p>', sandboxProxyUrl: SANDBOX_URL, onEvent, onSizeChanged });
    act(() => current().rendererProps.onSizeChanged!({ height: 40 }));
    expect(onSizeChanged).toHaveBeenCalledWith({ width: 0, height: 40 });
    act(() => current().rendererProps.onError!('proxy refused' as unknown as Error));
    expect(onEvent.mock.calls.map(([event]) => JSON.stringify(event)).join('\n')).toContain('AppRenderer error: proxy refused');
  });
});

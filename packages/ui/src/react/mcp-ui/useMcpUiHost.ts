/**
 * Adapts the official `@mcp-ui/client` AppRenderer to host callbacks and readiness state.
 * AppRenderer owns the sandbox iframe and handshake; the host supplies its proxy URL.
 * The first size report stands in for readiness because every Jini surface reports size
 * immediately after its handshake. Third-party Views that never report size time out.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppRendererProps } from '@mcp-ui/client';
import type { McpUiToolCall, McpUiToolCallHandler } from '@jini-ai/protocol/mcp-ui';

/** Deadline for the View's first size report. */
export const DEFAULT_INITIALIZED_TIMEOUT_MS = 4_000;

export type McpUiHostState = 'awaiting-ready' | 'ready' | 'timed-out' | 'errored';

export interface McpUiHostOptions {
  readonly html: string;
  /** URL serving the sandbox proxy page from features/mcp-ui/sandbox-proxy.js. */
  readonly sandboxProxyUrl: URL;
  readonly toolName?: string;
  /** Changing this remounts the AppRenderer keyed by the consumer. */
  readonly sessionKey?: string | number;
  readonly onToolCall?: McpUiToolCallHandler;
  /** Omit to refuse ui/open-link requests. */
  readonly onOpenLink?: (url: string) => void;
}

export interface McpUiHostResult {
  readonly state: McpUiHostState;
  readonly size: { readonly width: number; readonly height: number } | null;
  /** Spread onto AppRenderer, keyed by sessionKey ?? html. */
  readonly rendererProps: AppRendererProps;
}

const DEFAULT_TOOL_NAME = 'mcp-ui-surface';

/** Runs the Host-side adapter for one View through AppRenderer. */
export function useMcpUiHost(options: McpUiHostOptions): McpUiHostResult {
  const { html, sandboxProxyUrl } = options;
  const session = useMcpUiHostSession(options);
  const { state, size, optionsRef } = session;
  const { handleSizeChanged, handleError } = useMcpUiRendererStatus(session);
  const handleCallTool = useMcpUiCallTool({ optionsRef });
  const handleOpenLink = useMcpUiOpenLink({ optionsRef });
  const rendererProps = useMemo<AppRendererProps>(
    () => ({
      // Read the label once per document/proxy change; callbacks read the latest options.
      toolName: optionsRef.current.toolName ?? DEFAULT_TOOL_NAME,
      sandbox: { url: sandboxProxyUrl },
      html,
      onCallTool: handleCallTool,
      onOpenLink: handleOpenLink,
      onSizeChanged: handleSizeChanged,
      onError: handleError,
    }),
    [html, sandboxProxyUrl, handleCallTool, handleOpenLink, handleSizeChanged, handleError],
  );
  return { state, size, rendererProps };
}

function useMcpUiHostSession(options: McpUiHostOptions) {
  const [state, setState] = useState<McpUiHostState>('awaiting-ready');
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const settledRef = useRef(false);
  // Inline host callbacks must not recreate renderer callbacks and restart the handshake.
  const optionsRef = useRef(options);
  useEffect(() => {
    optionsRef.current = options;
  });
  const effectiveSessionKey = options.sessionKey ?? options.html;
  useMcpUiReadyWatchdog({ settledRef, setState, setSize, effectiveSessionKey });
  return { state, size, settledRef, optionsRef, setState, setSize };
}

function useMcpUiReadyWatchdog({ settledRef, setState, setSize, effectiveSessionKey }: Pick<
  ReturnType<typeof useMcpUiHostSession>, 'settledRef' | 'setState' | 'setSize'
> & { effectiveSessionKey: string | number }) {
  useEffect(() => {
    settledRef.current = false;
    setState('awaiting-ready');
    setSize(null);
    const timer = setTimeout(() => {
      if (settledRef.current) return;
      settledRef.current = true;
      setState('timed-out');
    }, DEFAULT_INITIALIZED_TIMEOUT_MS);
    return () => clearTimeout(timer);
    // The effective key represents both sessionKey and html, matching the renderer session.
  }, [effectiveSessionKey, settledRef, setState, setSize]);
}

function useMcpUiRendererStatus({ settledRef, setState, setSize }: Pick<
  ReturnType<typeof useMcpUiHostSession>, 'settledRef' | 'setState' | 'setSize'
>) {
  const handleSizeChanged = useCallback<NonNullable<AppRendererProps['onSizeChanged']>>(
    (params) => {
      if (!settledRef.current) {
        settledRef.current = true;
        setState('ready');
      }
      setSize({ width: params.width ?? 0, height: params.height ?? 0 });
    },
    [settledRef, setState, setSize],
  );
  const handleError = useCallback<NonNullable<AppRendererProps['onError']>>(
    () => {
      if (!settledRef.current) {
        settledRef.current = true;
        setState('errored');
      }
    },
    [settledRef, setState],
  );
  return { handleSizeChanged, handleError };
}

function useMcpUiCallTool({ optionsRef }: Pick<ReturnType<typeof useMcpUiHostSession>, 'optionsRef'>) {
  return useCallback<NonNullable<AppRendererProps['onCallTool']>>(
    async (params) => {
      const handler = optionsRef.current.onToolCall;
      if (handler === undefined) throw new Error('This host executes no tools.');
      const call: McpUiToolCall = {
        name: params.name,
        arguments: (params.arguments ?? {}) as Record<string, unknown>,
      };
      const result = await handler(call);
      // The installed SDK passes a resolved value through as JSON-RPC result without validating
      // CallToolResult. Preserve that boundary; rejection still propagates to the View as an error.
      return result as Awaited<ReturnType<NonNullable<AppRendererProps['onCallTool']>>>;
    },
    [optionsRef],
  );
}

function useMcpUiOpenLink({ optionsRef }: Pick<ReturnType<typeof useMcpUiHostSession>, 'optionsRef'>) {
  return useCallback<NonNullable<AppRendererProps['onOpenLink']>>(
    async ({ url }) => {
      const handler = optionsRef.current.onOpenLink;
      if (handler === undefined) return { isError: true };
      handler(url);
      return {};
    },
    [optionsRef],
  );
}

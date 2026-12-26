/**
 * @module react/mcp-ui/McpUiHost
 *
 * Mounts one MCP-UI View through the real `@mcp-ui/client` `AppRenderer` — the sandboxed iframe, the
 * handshake, and the frame sizing that follows the View's own `ui/notifications/size-changed` are
 * all `AppRenderer`'s job now; this component supplies the chrome (title, class, height clamping)
 * around it. See `useMcpUiHost.ts`'s module doc for what this swap changed and why.
 *
 * Thin on purpose, same as before — every protocol decision lives in `useMcpUiHost.ts`, so a
 * consumer needing different chrome writes that chrome against the hook rather than forking this.
 * This wrapper routes the View's teardown notification to the hook because it can identify the
 * rendered iframe and the client exposes no callback for that notification.
 *
 * It also themes the View: the host's live `--jini-*` theme is written into a Jini-built surface
 * document before it is handed over (`surfaces/host-theme.ts`), and a theme change starts a fresh
 * session with the re-themed document — the same remount any changed document gets.
 */
import { useEffect, useRef, type RefObject } from 'react';
import { isJsonRpcMessage, MCP_UI_VIEW_NOTIFICATIONS } from '@jini-ai/protocol/mcp-ui';
import { useT } from '../../features/i18n/context.js';
import { useMcpUiRenderer } from './useMcpUiRenderer.js';
import { useHostSurfaceTokens } from './useHostSurfaceTokens.js';
import { isFrameHeightCapped, readViewText, resolveFrameHeight, resolveThemedViewSession } from './mcp-ui-host-frame.js';
import { useMcpUiHost, type McpUiHostOptions } from './useMcpUiHost.js';

export interface McpUiHostProps extends McpUiHostOptions {
  /** The frame's accessible name — forwarded to `AppRenderer`'s `hostInfo`-independent wrapper `<div>`; the iframe itself has no `title` attribute in `@mcp-ui/client`'s own markup, so this labels the wrapper instead. */
  readonly title: string;
  readonly className?: string;
  /** Frame height before the View reports its own, and whenever `autoResize` is off. */
  readonly initialHeight?: number;
  /** Follow the View's reported height. Defaults to `true`. */
  readonly autoResize?: boolean;
  /** Ceiling for the followed height, so a View reporting an enormous size cannot push the rest of the page off-screen.
   *  While it cuts the View's reported height, the wrapper carries `data-mcpui-capped`. */
  readonly maxHeight?: number | undefined;
}

/** Hooks McpUiHost calls; defaults to the real ones, a test hands in fakes. */
export const defaultMcpUiHostHooks = { useHostSurfaceTokens, useMcpUiHost };
export type McpUiHostHooks = typeof defaultMcpUiHostHooks;

/**
 * Renders a View and runs its protocol session.
 *
 * @param props - See {@link McpUiHostProps}.
 */
export function McpUiHost({
  hooks = defaultMcpUiHostHooks, useMcpUiRendererHook = useMcpUiRenderer, useTHook = useT,
  useRendererFailureReportHook = useRendererFailureReport, useViewTeardownRequestsHook = useViewTeardownRequests, ...props
}: McpUiHostProps & {
  hooks?: McpUiHostHooks | undefined;
  useMcpUiRendererHook?: typeof useMcpUiRenderer;
  useTHook?: typeof useT;
  useRendererFailureReportHook?: typeof useRendererFailureReport;
  useViewTeardownRequestsHook?: typeof useViewTeardownRequests;
}) {
  const { title, className } = props;
  const t = useTHook();
  const { state: renderer, retry } = useMcpUiRendererHook(undefined, { timeoutMs: props.initializedTimeoutMs });
  useRendererFailureReportHook(renderer, props.onEvent);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const hostTokens = hooks.useHostSurfaceTokens(wrapperRef);
  const { html, sessionKey } = resolveThemedViewSession({ html: props.html, sessionKey: props.sessionKey, hostTokens });
  const host = hooks.useMcpUiHost({ ...props, html, sessionKey, rendererPending: renderer.status !== 'ready' || hostTokens === undefined });
  useViewTeardownRequestsHook(wrapperRef, host.requestTeardown);
  const reported = { reported: host.size?.height };
  const height = resolveFrameHeight(reported, props);
  const capped = isFrameHeightCapped(reported, props);
  const failed = renderer.status === 'failed';

  return (
    <div
      ref={wrapperRef}
      className={className}
      data-mcpui-host=""
      data-mcpui-state={failed ? 'errored' : host.state}
      data-mcpui-capped={capped ? '' : undefined}
      aria-label={title}
      // `colorScheme: 'normal'` (inherited by the iframe) keeps the frame see-through on a dark
      // host. Chrome paints an iframe's canvas OPAQUE (white) whenever the frame element's used
      // color-scheme differs from its document's, and a surface declares none -- so under a host's
      // `:root { color-scheme: dark }` every card sat in a white 16px frame (owner, 2026-10-21).
      // The frame takes the View's full reported height, so a capped wrapper must scroll it. The
      // failure notice is ordinary text: it takes its own height, up to the same cap.
      style={{ display: 'block', width: '100%', colorScheme: 'normal',
        ...(failed ? { maxHeight: props.maxHeight ?? height, overflow: 'auto' } : { height, ...(capped && { overflow: 'auto' }) }) }}
    >
      <McpUiRendererContent renderer={renderer} retry={retry} t={t} host={host} html={props.html}
        sessionKey={sessionKey} showFrame={hostTokens !== undefined} />
    </div>
  );
}

function useViewTeardownRequests(wrapperRef: RefObject<HTMLDivElement | null>, requestTeardown: () => void): void {
  useEffect(() => {
    const ownerWindow = wrapperRef.current?.ownerDocument.defaultView;
    if (!ownerWindow) return undefined;

    function receive(event: MessageEvent<unknown>): void {
      const message = { value: event.data };
      if (!isJsonRpcMessage(message) || 'id' in message.value
        || message.value.method !== MCP_UI_VIEW_NOTIFICATIONS.requestTeardown) return;
      // Scope the notification to this card’s current iframe, including after a session remount.
      const frameWindow = wrapperRef.current?.querySelector('iframe')?.contentWindow;
      if (frameWindow && event.source === frameWindow) requestTeardown();
    }

    ownerWindow.addEventListener('message', receive);
    return () => ownerWindow.removeEventListener('message', receive);
  }, [wrapperRef, requestTeardown]);
}

function failureReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Tells the host once per failed load, through the same callback the View session reports on. */
function useRendererFailureReport(renderer: ReturnType<typeof useMcpUiRenderer>['state'], onEvent: McpUiHostOptions['onEvent']) {
  const onEventRef = useRef(onEvent);
  useEffect(() => {
    onEventRef.current = onEvent;
  });
  useEffect(() => {
    if (renderer.status !== 'failed') return;
    onEventRef.current?.({
      direction: renderer.timedOut ? 'timeout' : 'rejected',
      note: `The view renderer failed to load: ${failureReason(renderer.error)}`,
    });
  }, [renderer]);
}

function McpUiRendererContent({ renderer, retry, t, host, html, sessionKey, showFrame }: {
  html: string;
  renderer: ReturnType<typeof useMcpUiRenderer>['state'];
  retry: () => void;
  t: ReturnType<typeof useT>;
  host: ReturnType<typeof useMcpUiHost>;
  sessionKey: string | number;
  showFrame: boolean;
}) {
  if (renderer.status === 'loading') return <p role="status">{t('Loading…')}</p>;
  if (renderer.status === 'failed') return <div role="alert">
    <p>{t('Could not load this view.')}</p>
    <p>{renderer.timedOut ? t('Loading took too long.') : failureReason(renderer.error)}</p>
    {renderer.repeated ? <p>{t('If it keeps failing, reload the page.')}</p> : null}
    <button type="button" onClick={retry}>{t('Try again')}</button>
    {readViewText({ html }).map((line, index) => <p key={index}>{line}</p>)}
  </div>;
  if (!showFrame) return null;
  // Keyed by the session so replacing the document remounts `AppRenderer` — a fresh
  // `AppBridge`, a fresh sandbox iframe, a fresh handshake. `AppRenderer` itself provides no
  // "replace the document in place" mode; remount via `key` is the supported way to start a
  // new session, per `@mcp-ui/client`'s own docs.
  const { Renderer } = renderer;
  return <Renderer key={sessionKey} ref={host.rendererRef} {...host.rendererProps} />;
}

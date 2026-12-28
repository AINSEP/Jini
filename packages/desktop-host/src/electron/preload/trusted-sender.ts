/**
 * @file Main's sender check for a message a preload sends: it must come from the expected window's
 * own main frame, showing an allowed URL. A channel name proves neither, since every frame and
 * window that shares the preload can send on it. Structural ports only, no Electron import.
 */

/** The fields of an Electron `IpcMainEvent` or `IpcMainInvokeEvent` the check reads. */
export interface SenderEvent {
  readonly sender?: unknown;
  /** `null` once the sending frame has navigated or been destroyed. */
  readonly senderFrame?: { readonly url?: unknown } | null | undefined;
}

/** The slice of the expected `BrowserWindow` the check reads. */
export interface SenderWindow {
  isDestroyed?(): boolean;
  readonly webContents: { readonly mainFrame: unknown };
}

export interface TrustedSenderRequired {
  readonly event: SenderEvent | null | undefined;
  /** The one window allowed to send, read at call time. Absent or destroyed refuses. */
  readonly window: SenderWindow | null | undefined;
  /** Judges the sending frame's current URL. Only `true` admits it. */
  readonly isAllowedUrl: (required: { url: string }) => boolean;
}

/**
 * Whether the message came from the expected window's main frame on an allowed URL. Returns false,
 * never throws, for anything it cannot prove, including a disposed frame or a throwing predicate.
 * @example if (!isTrustedSender({ event, window, isAllowedUrl })) throw new Error(refusal);
 * @complexity O(1) besides one `isAllowedUrl` call.
 */
export function isTrustedSender(
  { event, window, isAllowedUrl }: TrustedSenderRequired,
  { onError }: { onError?: (required: { error: unknown }) => void } = {},
): boolean {
  try {
    const url = mainFrameUrl({ event, window });
    return typeof url === 'string' && isAllowedUrl({ url }) === true;
  } catch (error) {
    // Electron throws from destroyed windows and disposed frames. Neither can be trusted.
    onError?.({ error });
    return false;
  }
}

/** The sending frame's URL, only when it is the expected window's own main frame. */
function mainFrameUrl({ event, window }: Pick<TrustedSenderRequired, 'event' | 'window'>): unknown {
  if (!event || !window || window.isDestroyed?.() === true) return undefined;
  const contents = window.webContents;
  const frame = event.senderFrame;
  // Both checks: a popup or guest is another sender, and a subframe is another frame.
  if (event.sender !== contents || !frame || frame !== contents.mainFrame) return undefined;
  return frame.url;
}

/**
 * @module react/mcp-ui/mcp-ui-host-frame
 *
 * Pure decisions behind `McpUiHost.tsx`'s chrome — which document a View is handed, which session
 * key it runs under, and how tall its frame is — kept out of the component so each rule is one
 * small, directly testable function. No protocol or sandbox decision lives here.
 */
import { applyHostSurfaceTokens, type HostSurfaceTokens } from '../../features/mcp-ui/surfaces/host-theme.js';

const DEFAULT_INITIAL_HEIGHT = 220;
const DEFAULT_MAX_HEIGHT = 720;

/** The document a View is mounted with, and the session key that remounts it when it changes. */
interface ThemedViewSession {
  readonly html: string;
  readonly sessionKey: string;
}

/**
 * Writes the host's live theme into a Jini-built surface document and derives the session key.
 *
 * @param input - The caller's document, its optional session key, and the host's tokens
 *   (`undefined` until the wrapper has been measured).
 * @returns The document to mount and the key to mount it under.
 */
export function resolveThemedViewSession(input: {
  readonly html: string;
  readonly sessionKey: string | number | undefined;
  readonly hostTokens: HostSurfaceTokens | undefined;
}): ThemedViewSession {
  const { hostTokens } = input;
  const html = hostTokens === undefined ? input.html : applyHostSurfaceTokens({ html: input.html, tokens: hostTokens });
  // Only a document the theme actually changed takes the theme into its key, so a third-party View
  // (left untouched) never remounts when the host's theme moves.
  const sessionKey = `${String(input.sessionKey ?? input.html)}${html === input.html ? '' : JSON.stringify(hostTokens)}`;
  return { html, sessionKey };
}

/**
 * The frame height: the View's reported height (clamped to `[1, maxHeight]`) while following it,
 * otherwise the fixed initial height.
 *
 * @param input - The height the View last reported, if any.
 * @param options - `initialHeight` (default 220), `autoResize` (default `true`), `maxHeight` (default 720).
 * @returns The frame height in pixels.
 */
export function resolveFrameHeight(
  input: { readonly reported: number | undefined },
  options: { readonly initialHeight?: number; readonly autoResize?: boolean; readonly maxHeight?: number | undefined } = {},
): number {
  const { initialHeight = DEFAULT_INITIAL_HEIGHT, autoResize = true, maxHeight = DEFAULT_MAX_HEIGHT } = options;
  const { reported } = input;
  return autoResize && reported !== undefined ? Math.min(Math.max(reported, 1), maxHeight) : initialHeight;
}

/**
 * Whether the frame is shorter than the View asked for: it is following the reported height and
 * `maxHeight` cut it, so part of the View is only reachable by scrolling inside the frame.
 */
export function isFrameHeightCapped(
  input: { readonly reported: number | undefined },
  options: { readonly autoResize?: boolean; readonly maxHeight?: number | undefined } = {},
): boolean {
  const { autoResize = true, maxHeight = DEFAULT_MAX_HEIGHT } = options;
  const { reported } = input;
  return autoResize && reported !== undefined && reported > maxHeight;
}

/**
 * The words a View document shows, one text run per line, for when the View itself cannot be
 * mounted: the person can still read the question and its choices and answer in words. The document
 * is parsed inertly (no script runs, nothing is fetched), and markup it does not show is left out.
 *
 * @complexity O(n) in the document's length.
 */
export function readViewText({ html }: { readonly html: string }): readonly string[] {
  if (typeof DOMParser === 'undefined') return [];
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  body.querySelectorAll('script, style, template, noscript, [hidden], [aria-hidden="true"]').forEach((node) => node.remove());
  const walker = body.ownerDocument.createTreeWalker(body, 4 /* NodeFilter.SHOW_TEXT */);
  const lines: string[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const text = node.textContent?.replace(/\s+/g, ' ').trim();
    if (text) lines.push(text);
  }
  return lines;
}

/**
 * The wrapper's inline style.
 *
 * `colorScheme: 'normal'` (inherited by the iframe) keeps the frame see-through on a dark
 * host. Chrome paints an iframe's canvas OPAQUE (white) whenever the frame element's used
 * color-scheme differs from its document's, and a surface declares none -- so under a host's
 * `:root { color-scheme: dark }` every card sat in a white 16px frame (owner, 2026-10-21).
 *
 * The frame takes the View's full reported height, so a capped wrapper must scroll it. The
 * failure notice is ordinary text: it takes its own height, up to the same cap.
 */
export function resolveWrapperStyle(
  { height, capped, failed }: { readonly height: number; readonly capped: boolean; readonly failed: boolean },
  { maxHeight }: { readonly maxHeight?: number | undefined } = {},
) {
  const base = { display: 'block', width: '100%', colorScheme: 'normal' } as const;
  if (failed) return { ...base, maxHeight: maxHeight ?? height, overflow: 'auto' };
  return capped ? { ...base, height, overflow: 'auto' } : { ...base, height };
}

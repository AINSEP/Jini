/**
 * @file Fetches one site's cached preview image on demand.
 *
 * The host's site record carries a `previewVersion` — a version token, never the image: a frequent
 * site-list poll cannot carry an image payload. This hook is the on-demand fetch that token exists to
 * trigger: it asks the injected bridge once per distinct version rather than once per poll.
 *
 * Refetches when `previewVersion` CHANGES, not when it "increases". The token is a filesystem
 * mtime (the host's preview store), and a restored backup or a clock-skewed capture can move it
 * backward as easily as forward — a growth check would silently keep serving a stale image in
 * exactly that case. React's dependency-array comparison (`Object.is`) already does the right thing
 * here for free; the only discipline this file owes is not "improving" it into a `>` comparison.
 */
import { useEffect, useState } from "react";

/** The one bridge method this hook calls; channel names stay with the host. */
export interface SitePreviewBridge {
  getSitePreview: (required: { id: string }) => Promise<string | null>;
}

/**
 * `null` until a capture exists, the fetch has not resolved yet, or the fetch failed — all three
 * render identically, as no image, which is exactly the card tile's existing fallback (the
 * placeholder). The caller does not need to tell those apart: whichever it is, there is nothing to show.
 *
 * `getBridge` is the host's preload bridge lookup. Keep it stable: it is an effect dependency, so a
 * new function each render would refetch each render.
 *
 * @complexity O(1) plus one IPC round trip per distinct `previewVersion`.
 */
export function useSitePreview(
  { id, previewVersion, getBridge }: { id: string; previewVersion: number | null; getBridge: () => SitePreviewBridge | undefined },
  _options: Record<string, never> = {},
): string | null {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    const bridge = getBridge();
    if (previewVersion === null) {
      setUrl(null);
      return undefined;
    }
    if (bridge === undefined) return undefined;

    // Ignore replies after the card moves to another site or capture.
    let cancelled = false;
    const settle = ({ next }: { next: string | null | undefined }) => {
      if (!cancelled && next !== undefined) setUrl(next);
    };
    bridge.getSitePreview({ id })
      .then((next) => settle({ next }))
      .catch(() => settle({ next: null }));
    return () => {
      cancelled = true;
    };
  }, [id, previewVersion, getBridge]);

  return url;
}

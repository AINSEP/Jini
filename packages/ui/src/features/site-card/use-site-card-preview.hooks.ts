/**
 * @file A site card's preview image: which URL to show, and the placeholder when there is none.
 *
 * The host's listing snapshot carries only a version token per site (`previewVersions`), never the
 * bytes; the image is fetched by the browser itself from a URL that embeds that version, so a
 * repeated listing poll re-renders the same `src` and costs no request, and a new capture is a new
 * URL. The host's server decides when to capture, and the host builds the address (`urlFor`): this
 * feature never knows the host's routes or workspace layout.
 */
import { useCallback, useState } from "react";

export interface SiteCardPreviewArgs {
  site: { name: string };
  snapshot: { previewVersions?: Record<string, number> };
  /** Injected by the host: the preview address for a site name and capture version. */
  urlFor: (args: { name: string; version: number }) => string;
}

/**
 * Pure: the card preview for `site` from the listing's version tokens.
 * @complexity O(1).
 */
export function resolveSiteCardPreview(
  { site, snapshot, urlFor }: SiteCardPreviewArgs,
  _optional: Record<string, never> = {},
): string | null {
  const version = snapshot.previewVersions?.[site.name];
  return version === undefined ? null : urlFor({ name: site.name, version });
}

/**
 * {@link resolveSiteCardPreview} plus the one piece of state it needs: an image URL that failed to
 * load falls back to the placeholder until a new capture changes the URL, so a broken or deleted
 * file never leaves the browser's broken-image glyph on a card.
 * @complexity O(1) per render.
 */
export function useSiteCardPreview(
  required: SiteCardPreviewArgs,
  _optional: Record<string, never> = {},
): { src: string | null; onError: () => void } {
  const src = resolveSiteCardPreview(required);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const onError = useCallback(() => setFailedSrc(src), [src]);
  return { src: src === failedSrc ? null : src, onError };
}

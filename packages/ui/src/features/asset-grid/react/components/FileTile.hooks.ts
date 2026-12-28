import { useState } from 'react';

/** Drops a preview that failed to load; a new source is tried again. */
export function useTilePreview(previewSrc: string | null | undefined, _options: Record<string, never> = {}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  return {
    src: previewSrc && previewSrc !== failedSrc ? previewSrc : null,
    onError: () => setFailedSrc(previewSrc ?? null),
  };
}

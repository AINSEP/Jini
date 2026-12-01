import type { AdminMedia } from "@jini-ai/core/contracts/site/cms-admin-media";

/** The card note for a video Chrome may refuse to play (its key is the English text). */
const CHROME_PLAYBACK_NOTE = "This video may not play in Chrome.";

/** Chrome can refuse HEVC uploads at or below the size where the server converts them. */
export function ChromePlaybackNote({ item, t, maxUploadBytes }: { item: Pick<AdminMedia, "videoCodec" | "byteSize">; t: (key: string) => string; maxUploadBytes: number }, _optional = {}) {
  const mayNotPlay = item.videoCodec === "hevc" && typeof item.byteSize === "number" && item.byteSize <= maxUploadBytes;
  return mayNotPlay ? <p className="media-card-note">{t(CHROME_PLAYBACK_NOTE)}</p> : null;
}

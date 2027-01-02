import { createConsoleLogger } from '@jini-ai/core/primitives';
import { imageSize } from "image-size";
import { sniffContentType } from "./content-type-sniffer.js";
import { isAudioOnlyMp4 } from "./mp4-tracks.js";
import { MediaValidationError } from "./types.js";

// Sharp's existing default input ceiling, checked before handing a raster to a decoder.
const MAX_PIXELS = 268_402_689;
const raster: ReadonlySet<string> = new Set(["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif"]);
const mp4: ReadonlySet<string> = new Set(["video/mp4", "video/x-m4v", "video/quicktime"]);

function sameType(bytes: Uint8Array, actual: string, declared: string): boolean {
  if (actual === declared || (mp4.has(actual) && mp4.has(declared))) return true;
  // `video/mp4` is also the general name for the container, which an audio-only file may be given.
  return actual === "audio/mp4" && declared === "video/mp4" && isAudioOnlyMp4({ bytes });
}

function dimensions(bytes: Uint8Array, probe: typeof imageSize) {
  try {
    return probe(bytes);
  } catch (error) {
    createConsoleLogger({ prefix: '' }).warn({ message: 'Image dimensions unavailable' }, { error });
    // Some existing adapters supply only a signature. Unknown dimensions are not a decode verdict.
    return undefined;
  }
}

export function checkMediaIntake({ bytes, declared }: { bytes: Uint8Array; declared: string }, probe = imageSize): void {
  const actual = sniffContentType({ bytes });
  if (actual === "application/octet-stream") return;
  const size = raster.has(actual) ? dimensions(bytes, probe) : undefined;
  // A signature alone can identify the storage type but cannot verify a raster header.
  if (raster.has(actual) && !size) return;
  if (!sameType(bytes, actual, declared)) {
    throw new MediaValidationError({ message: `Declared type '${declared}' does not match '${actual}' in the file.` });
  }
  if (size) checkPixelCount(size);
}

function checkPixelCount(size: { width: number; height: number }) {
  if (size.width < 1 || size.height < 1 || size.width * size.height > MAX_PIXELS) {
    throw new MediaValidationError({ message: `Image dimensions ${size.width} × ${size.height} must contain 1 to ${MAX_PIXELS} pixels.` });
  }
}

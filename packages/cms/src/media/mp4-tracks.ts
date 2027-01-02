/** @file Tells an audio-only MP4 from a video. Both use the same container, and a generic major brand
 * such as `isom` names neither, so the movie's track list decides. */

interface Box { readonly type: string; readonly start: number; readonly end: number }

/** Track handlers that hold pictures: video, auxiliary video (an alpha channel) and still images. */
const PICTURE_HANDLERS: ReadonlySet<string> = new Set(["vide", "auxv", "pict"]);

function tagAt(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + 4));
}

/** The box at `offset`, or nothing when its header or declared size does not fit before `limit`. */
function readBox(bytes: Uint8Array, offset: number, limit: number): Box | undefined {
  if (offset + 8 > limit) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const small = view.getUint32(offset);
  const large = small === 1;
  if (large && offset + 16 > limit) return undefined;
  const header = large ? 16 : 8;
  // Size 0 means the box runs to the end of its container.
  const size = large ? Number(view.getBigUint64(offset + 8)) : small || limit - offset;
  if (size < header || size > limit - offset) return undefined;
  return { type: tagAt(bytes, offset + 4), start: offset + header, end: offset + size };
}

/** Every box between `start` and `end`, or nothing when they do not fill it exactly. */
function readBoxes(bytes: Uint8Array, { start, end }: Pick<Box, "start" | "end">): Box[] | undefined {
  const boxes: Box[] = [];
  for (let offset = start; offset < end;) {
    const box = readBox(bytes, offset, end);
    if (!box) return undefined;
    boxes.push(box);
    offset = box.end;
  }
  return boxes;
}

function listsBrand(bytes: Uint8Array, { start, end }: Box, brand: string): boolean {
  // The major brand and its minor version come before the compatible brands.
  for (let offset = start + 8; offset + 4 <= end; offset += 4) if (tagAt(bytes, offset) === brand) return true;
  return false;
}

/** Every box of one type directly inside `parent`, or one `undefined` when it has none or cannot be read. */
function childBoxes(bytes: Uint8Array, parent: Box | undefined, type: string): (Box | undefined)[] {
  const found = parent && readBoxes(bytes, parent)?.filter(box => box.type === type);
  return found?.length ? found : [undefined];
}

/** What a track holds, or nothing when the track does not say. A malformed track can repeat either box,
 * and readers differ on which one counts, so each is listed. */
function trackHandlerTypes(bytes: Uint8Array, track: Box): (string | undefined)[] {
  return childBoxes(bytes, track, "mdia").flatMap(media => childBoxes(bytes, media, "hdlr")).map(handler =>
    // The handler type follows four bytes of version and flags and a four-byte reserved field.
    handler && handler.start + 12 <= handler.end ? tagAt(bytes, handler.start + 8) : undefined);
}

/** The handler of every track in the file. A track that cannot be read leaves an `undefined`. */
function trackHandlers(bytes: Uint8Array, boxes: readonly Box[]): (string | undefined)[] {
  return boxes.filter(({ type }) => type === "moov").flatMap(movie => {
    const parts = readBoxes(bytes, movie);
    return parts ? parts.filter(({ type }) => type === "trak").flatMap(track => trackHandlerTypes(bytes, track)) : [undefined];
  });
}

/**
 * `true` when the file lists `M4A ` as a compatible brand, has a sound track, and every track is known
 * not to hold pictures. A cut or malformed file is not known, so it is `false`.
 * @complexity O(boxes): box sizes are followed and media data is skipped.
 */
export function isAudioOnlyMp4({ bytes }: { bytes: Uint8Array }, _optional: Record<string, never> = {}): boolean {
  const ftyp = readBox(bytes, 0, bytes.length);
  if (ftyp?.type !== "ftyp" || !listsBrand(bytes, ftyp, "M4A ")) return false;
  const boxes = readBoxes(bytes, { start: 0, end: bytes.length });
  if (!boxes) return false;
  const handlers = trackHandlers(bytes, boxes);
  return handlers.includes("soun") && handlers.every(handler => handler !== undefined && !PICTURE_HANDLERS.has(handler));
}

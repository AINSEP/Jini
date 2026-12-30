type Span = { start: number; payload: number; end: number };

function movieBox(view: DataView, start: number, limit: number): Span | undefined {
  if (start + 8 > limit) return undefined;
  const size = view.getUint32(start);
  if (size === 1 && start + 16 > limit) return undefined;
  const payload = start + (size === 1 ? 16 : 8);
  const declared = size === 1 ? Number(view.getBigUint64(start + 8)) : size;
  const end = size === 0 ? limit : start + declared;
  if (end < payload || end > limit) return undefined;
  return { start, payload, end };
}

const MOVIE_METADATA: ReadonlySet<number> = new Set([0x75647461, 0x6d657461, 0x584d505f, 0xa978797a, 0x6c6f6369]); // udta, meta, XMP_, ©xyz, loci
const MOVIE_CHILDREN: ReadonlyMap<number, number> = new Map([[0x6d6f6f76, 0], [0x7472616b, 1], [0x6d646961, 2]]); // moov, trak, mdia
const XMP_UUID = [0xbe7acfcb, 0x97a942e8, 0x9c719994, 0x91e3afac] as const;

function isMovieMetadata(view: DataView, box: Span, type: number): boolean {
  if (MOVIE_METADATA.has(type)) return true;
  return type === 0x75756964 && box.end - box.payload >= 16 && // uuid
    XMP_UUID.every((word, index) => view.getUint32(box.payload + index * 4) === word);
}

/** Clearing a box as free space preserves offsets in stco/co64 and makes byte ranges stable. */
function scrubMovieBoxes(view: DataView, start: number, limit: number, level: number, replace: (box: Span) => void): void {
  for (let box = movieBox(view, start, limit); box; box = movieBox(view, box.end, limit)) {
    const type = view.getUint32(box.start + 4);
    if (isMovieMetadata(view, box, type)) {
      replace(box);
      continue;
    }
    if (MOVIE_CHILDREN.get(type) === level) scrubMovieBoxes(view, box.payload, box.end, level + 1, replace);
  }
}

type Vint = { value: number; width: number; unknown: boolean };
type Element = Span & { id: number; unknown: boolean };

function vint(bytes: Uint8Array, start: number, limit: number, id = false): Vint | undefined {
  const first = bytes[start] ?? 0;
  const width = Math.clz32(first) - 23;
  if (width > (id ? 4 : 8) || start + width > limit) return undefined;
  const mask = (1 << (8 - width)) - 1;
  let value = id ? first : first & mask;
  let unknown = !id && value === mask;
  for (let index = start + 1; index < start + width; index++) {
    const byte = bytes[index]!;
    value = value * 256 + byte;
    unknown = unknown && byte === 255;
  }
  return { value, width, unknown };
}

function element(bytes: Uint8Array, start: number, limit: number): Element | undefined {
  if (start >= limit) return undefined;
  const id = vint(bytes, start, limit, true);
  const size = id && vint(bytes, start + id.width, limit);
  if (!id || !size) return undefined;
  const payload = start + id.width + size.width;
  const end = size.unknown ? limit : payload + size.value;
  if (end > limit) return undefined;
  return { id: id.value, start, payload, end, unknown: size.unknown };
}

const SEGMENT = 0x18538067;
const CLUSTER = 0x1f43b675;
const TAGS = 0x1254c367;
const CRC_32 = 0xbf;
const SEGMENT_CHILDREN: ReadonlySet<number> = new Set([0x114d9b74, 0x1549a966, 0x1654ae6b, CLUSTER, 0x1c53bb6b, 0x1941a469, 0x1043a770, TAGS]);

/** An unknown-length streaming cluster ends at its next segment-level sibling. */
function streamingClusterEnd(bytes: Uint8Array, cluster: Element): number {
  for (let part = element(bytes, cluster.payload, cluster.end); part; part = element(bytes, part.end, cluster.end)) {
    if (SEGMENT_CHILDREN.has(part.id)) return part.start;
  }
  return cluster.end;
}

function scrubWebmSegment(bytes: Uint8Array, segment: Span, replace: (span: Span) => void): void {
  let checksum: Span | undefined;
  let changed = false;
  for (let part = element(bytes, segment.payload, segment.end); part;) {
    if (part.id === TAGS) {
      replace(part);
      changed = true;
    }
    if (part.id === CRC_32) checksum = part;
    const end = part.id === CLUSTER && part.unknown ? streamingClusterEnd(bytes, part) : part.end;
    part = element(bytes, end, segment.end);
  }
  // The segment CRC is optional and no longer describes the transformed bytes.
  if (changed && checksum) replace(checksum);
}

function writeVoid(bytes: Uint8Array, span: Span): void {
  const length = span.end - span.start;
  let width = 1;
  while (length - 1 - width >= 2 ** (7 * width) - 1) width++;
  let size = length - 1 - width;
  bytes[span.start] = 0xec;
  for (let offset = span.start + width; offset > span.start; offset--) {
    bytes[offset] = size % 256;
    size = Math.floor(size / 256);
  }
  bytes[span.start + 1]! |= 1 << (8 - width);
  bytes.fill(0, span.start + width + 1, span.end);
}

/** Scrub public container tags while preserving playback tracks, orientation and byte offsets.
 * Clone only on the first write so stored originals and untagged video need no extra copy. */
export function stripPublicVideoMetadata({ contentType, bytes }: { contentType: string; bytes: Uint8Array }): Uint8Array {
  let output: Uint8Array | undefined;
  const copy = () => output ??= new Uint8Array(bytes);
  if (contentType === 'video/webm') {
    for (let part = element(bytes, 0, bytes.length); part; part = element(bytes, part.end, bytes.length)) {
      if (part.id === SEGMENT) scrubWebmSegment(bytes, part, span => writeVoid(copy(), span));
    }
  } else {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    scrubMovieBoxes(view, 0, bytes.length, 0, box => {
      const writable = copy();
      writable.set([0x66, 0x72, 0x65, 0x65], box.start + 4); // free
      writable.fill(0, box.payload, box.end);
    });
  }
  return output ?? bytes;
}

import { malformed } from './errors.js';
import type { ExifAllowList, ExifDirectory, Scrub } from './exif.js';
import { assertIccProfile } from './icc.js';

const ORIENTATION = 274;
const ICC = 34675;
const LOCATION = 34853;
const TYPE_SIZE: readonly number[] = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
const LINKS: ReadonlySet<number> = new Set([330, 34665, LOCATION, 40965]);
const IMAGE_TAGS: ReadonlySet<number> = new Set([
  254, 255, 256, 257, 258, 259, 262, 263, 266, 273, 277, 278, 279, 280, 281,
  282, 283, 284, 290, 291, 292, 293, 296, 301, 317, 318, 319, 320, 321,
  322, 323, 324, 325, 332, 334, 336, 338, 339, 340, 341, 342, 347,
  529, 530, 531, 532,
]);
// Opaque maker directories and obsolete JPEG offsets cannot be copied as ordinary EXIF values.
const IMAGE_STORAGE_TAGS: ReadonlySet<number> = new Set([273, 279, 324, 325, 347]);
const UNSAFE_TAGS: ReadonlySet<number> = new Set([288, 289, 513, 514, 519, 520, 521, 37500]);

interface Range { start: number; end: number }
interface Field extends Range { tag: number; type: number; count: number; entry: number }
interface Directory extends Range { fields: Field[]; next: number; image: boolean; kind: ExifDirectory }
interface Layout {
  bytes: Buffer;
  short: (offset: number) => number;
  long: (offset: number) => number;
  putShort: (output: Buffer, value: number, offset: number) => void;
  putLong: (output: Buffer, value: number, offset: number) => void;
}

function layout(bytes: Buffer): Layout {
  const order = bytes.toString('latin1', 0, 2);
  if (bytes.length < 8 || (order !== 'II' && order !== 'MM')) return malformed();
  const little = order === 'II';
  const short = little ? bytes.readUInt16LE.bind(bytes) : bytes.readUInt16BE.bind(bytes);
  const long = little ? bytes.readUInt32LE.bind(bytes) : bytes.readUInt32BE.bind(bytes);
  if (short(2) !== 42) return malformed();
  return {
    bytes, short, long,
    putShort: little ? (b, v, p) => b.writeUInt16LE(v, p) : (b, v, p) => b.writeUInt16BE(v, p),
    putLong: little ? (b, v, p) => b.writeUInt32LE(v, p) : (b, v, p) => b.writeUInt32BE(v, p),
  };
}

function range(bytes: Buffer, start: number, size: number): Range {
  if (start < 8 || size < 1 || start + size > bytes.length) return malformed();
  return { start, end: start + size };
}

function readField(tiff: Layout, entry: number): Field {
  const { bytes, short, long } = tiff;
  const tag = short(entry);
  const type = short(entry + 2);
  const count = long(entry + 4);
  const size = (TYPE_SIZE[type] ?? 0) * count;
  const start = size <= 4 ? entry + 8 : long(entry + 8);
  return { tag, type, count, entry, ...range(bytes, start, size) };
}

function readDirectory(tiff: Layout, { offset: start, image, kind }: DirectoryRef): Directory {
  const { bytes, short, long } = tiff;
  range(bytes, start, 2);
  const count = short(start);
  const { end } = range(bytes, start, 6 + 12 * count);
  const tags = new Set<number>();
  const fields = [];
  for (let index = 0; index < count; index++) {
    const field = readField(tiff, start + 2 + index * 12);
    if (tags.has(field.tag)) return malformed();
    tags.add(field.tag);
    fields.push(field);
  }
  return { start, end, fields, next: long(end - 4), image, kind };
}

/** A sub-image or next directory stays the kind of its parent. */
const LINK_KINDS: ReadonlyMap<number, ExifDirectory> = new Map([[34665, 'exif'], [LOCATION, 'gps'], [40965, 'interop']]);

function links(tiff: Layout, field: Field, { image, kind }: Pick<Directory, 'image' | 'kind'>): DirectoryRef[] {
  if (field.type !== 4 && field.type !== 13) return malformed();
  if (field.count > 1024 || (field.tag !== 330 && field.count !== 1)) return malformed();
  return Array.from({ length: field.count }, (_, index) => ({
    offset: tiff.long(field.start + 4 * index) || malformed(),
    image: image && field.tag === 330,
    kind: LINK_KINDS.get(field.tag) ?? kind,
  }));
}

interface DirectoryRef { offset: number; image: boolean; kind: ExifDirectory }

function queueLinks(tiff: Layout, directory: Directory, pending: DirectoryRef[]): void {
  if (directory.next) pending.push({ offset: directory.next, image: directory.image, kind: directory.kind });
  for (const field of directory.fields) {
    if (LINKS.has(field.tag)) pending.push(...links(tiff, field, directory));
    if (pending.length > 1024) malformed();
  }
}

function directories(tiff: Layout, image: boolean): Directory[] {
  const pending: DirectoryRef[] = [{ offset: tiff.long(4), image, kind: 'image' }];
  const seen = new Set<number>();
  const result = [];
  let entries = 0;
  for (const node of pending) {
    if (seen.has(node.offset) || pending.length > 1024) return malformed();
    seen.add(node.offset);
    const directory = readDirectory(tiff, node);
    entries += directory.fields.length;
    if (entries > 65_536) return malformed();
    result.push(directory);
    queueLinks(tiff, directory, pending);
  }
  return result;
}

function unsigned(tiff: Layout, field: Field, index: number): number {
  if (field.type === 3) return tiff.short(field.start + index * 2);
  if (field.type === 4) return tiff.long(field.start + index * 4);
  return malformed();
}

function pixelRanges(tiff: Layout, fields: Map<number, Field>, offsetTag: number, countTag: number): Range[] {
  const offsets = fields.get(offsetTag);
  const counts = fields.get(countTag);
  if (!offsets && !counts) return [];
  if (!offsets || !counts || counts.count !== offsets.count || counts.count > 65_536) return malformed();
  return Array.from({ length: counts.count }, (_, index) =>
    range(tiff.bytes, unsigned(tiff, offsets, index), unsigned(tiff, counts, index)));
}

function picture(tiff: Layout, directory: Directory): Range[] {
  const fields = new Map(directory.fields.map(field => [field.tag, field]));
  const compression = fields.get(259);
  if (compression && unsigned(tiff, compression, 0) === 6) return malformed();
  const strips = pixelRanges(tiff, fields, 273, 279);
  const tiles = pixelRanges(tiff, fields, 324, 325);
  if (Boolean(strips.length) === Boolean(tiles.length)) return malformed();
  return strips.length ? strips : tiles;
}

function validateOrientation(tiff: Layout, { type, count, start }: Field): true {
  if (type !== 3 || count !== 1) return malformed();
  const value = tiff.short(start);
  return (value >= 1 && value <= 8) || malformed();
}

const SINGLE_IMAGE_VALUES: ReadonlySet<number> = new Set([
  254, 255, 256, 257, 259, 262, 263, 266, 277, 278, 282, 283, 284, 290, 291,
  292, 293, 296, 317, 321, 322, 323, 332, 334, 531,
]);

function validateImageField({ tag, type, count }: Field): boolean {
  if (tag === 347) return type === 7 || malformed();
  if (type === 2 || type === 7) return malformed();
  if (SINGLE_IMAGE_VALUES.has(tag) && count !== 1) return malformed();
  return true;
}

function validateProfile(tiff: Layout, field: Field): true {
  if (field.type !== 1 && field.type !== 7) return malformed();
  assertIccProfile(tiff.bytes.subarray(field.start, field.end));
  return true;
}

function keepField(tiff: Layout, field: Field, { image, kind }: Directory, allow: ExifAllowList): boolean {
  const { tag, type } = field;
  if (tag === ORIENTATION) return validateOrientation(tiff, field);
  if (tag === ICC) return validateProfile(tiff, field);
  if (LINKS.has(tag)) return true;
  if (UNSAFE_TAGS.has(tag) || type === 13) return false;
  if (image && IMAGE_TAGS.has(tag)) return validateImageField(field);
  if (IMAGE_STORAGE_TAGS.has(tag)) return false;
  return allow.has(tag, kind);
}

function copyDirectory(tiff: Layout, output: Buffer, directory: Directory, fields: Field[], next: number): void {
  tiff.putShort(output, fields.length, directory.start);
  let at = directory.start + 2;
  for (const field of fields) {
    tiff.bytes.copy(output, at, field.entry, field.entry + 8);
    const end = field.end - field.start > 4 ? field.entry + 12 : field.end;
    tiff.bytes.copy(output, at + 8, field.entry + 8, end);
    at += 12;
  }
  tiff.putLong(output, next, at);
}

function verifyRanges(ranges: Range[]): void {
  ranges.sort((a, b) => a.start - b.start);
  let end = 8;
  for (const range of ranges) {
    if (range.start < end) malformed();
    end = range.end;
  }
}

function external(field: Field): boolean {
  return field.end - field.start > 4;
}

function plan(tiff: Layout, embedded: boolean, scrub: Scrub) {
  const source = directories(tiff, !embedded);
  const imageData: Range[] = [];
  for (const directory of source) {
    if (directory.image) imageData.push(...picture(tiff, directory));
    if (imageData.length > 65_536) return malformed();
  }
  const values = source.flatMap(directory => directory.fields.filter(external));
  verifyRanges([...source, ...values, ...imageData]);
  const retained = pruneDirectories(tiff, source, scrub);
  return { retained, payload: [...retained.flatMap(({ fields }) => fields.filter(external)), ...imageData] };
}

function keepsLink(tiff: Layout, field: Field, directory: Directory, active: ReadonlySet<number>, scrub: Scrub): boolean {
  const kept = links(tiff, field, directory).some(({ offset }) => active.has(offset));
  if (!kept && field.tag === LOCATION) scrub.found({ kind: 'block', name: 'location' });
  return kept;
}

function keepsValue(tiff: Layout, field: Field, directory: Directory, scrub: Scrub): boolean {
  const kept = keepField(tiff, field, directory, scrub.allow);
  if (!kept) scrub.found({ kind: 'exif-field', tag: field.tag });
  return kept;
}

function pruneDirectories(tiff: Layout, source: Directory[], scrub: Scrub) {
  const active = new Set<number>();
  // Children follow parents in the parsed order. Read backwards to drop pointers
  // to empty metadata directories, including empty thumbnail and location directories.
  const kept = source.toReversed().map(directory => {
    const fields = directory.fields.filter(field => {
      if (!keepsValue(tiff, field, directory, scrub)) return false;
      return !LINKS.has(field.tag) || keepsLink(tiff, field, directory, active, scrub);
    });
    const next = active.has(directory.next) ? directory.next : 0;
    if (fields.length || next || directory.image) active.add(directory.start);
    return { directory, fields, next };
  }).reverse();
  const reachable = new Set([tiff.long(4)]);
  return kept.filter(({ directory, fields, next }) => {
    if (!reachable.has(directory.start)) return false;
    if (next) reachable.add(next);
    for (const field of fields.filter(field => LINKS.has(field.tag))) {
      for (const { offset } of links(tiff, field, directory)) reachable.add(offset);
    }
    return true;
  });
}

/** Keep original offsets but write into zeroed storage so directory padding and gaps cannot carry metadata. */
export function stripTiff(bytes: Buffer, scrub: Scrub, embedded = false): Buffer | undefined {
  const tiff = layout(bytes);
  const { retained, payload } = plan(tiff, embedded, scrub);
  if (embedded && !retained.some(({ fields }) => fields.some(field => !LINKS.has(field.tag)))) return undefined;
  let length = 8;
  for (const { directory, fields } of retained) length = Math.max(length, directory.start + 6 + 12 * fields.length);
  for (const { end } of payload) length = Math.max(length, end);
  const output = Buffer.alloc(length);
  bytes.copy(output, 0, 0, 8);
  for (const { start, end } of payload) bytes.copy(output, start, start, end);
  for (const { directory, fields, next } of retained) copyDirectory(tiff, output, directory, fields, next);
  return output;
}

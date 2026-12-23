const EXIF_PREFIX = Buffer.from('Exif\0\0');
const ORIENTATION = 0x112;

export function malformed(): never {
  throw new Error('Invalid or unsupported image data');
}

export function isExif(bytes: Buffer): boolean {
  return bytes.subarray(0, EXIF_PREFIX.length).equals(EXIF_PREFIX);
}

/** Replace the metadata block with an IFD containing only the rendering orientation.
 * Orientation shares the original block with camera and location tags, so removing the
 * whole block without this replacement can rotate or mirror the resulting image.
 */
export function orientationOnly(bytes: Buffer): Buffer | undefined {
  const prefix = isExif(bytes) ? EXIF_PREFIX : Buffer.alloc(0);
  const tiff = bytes.subarray(prefix.length);
  const orientation = readOrientation(tiff);
  if (orientation === undefined) return undefined;

  const output = Buffer.alloc(26);
  output.write('II');
  output.writeUInt16LE(42, 2);
  output.writeUInt32LE(8, 4);
  output.writeUInt16LE(1, 8);
  output.writeUInt16LE(ORIENTATION, 10);
  output.writeUInt16LE(3, 12);
  output.writeUInt32LE(1, 14);
  output.writeUInt16LE(orientation, 18);
  return Buffer.concat([prefix, output]);
}

function readOrientation(tiff: Buffer): number | undefined {
  const order = byteOrder(tiff);
  const short = (offset: number) => order === 'II' ? tiff.readUInt16LE(offset) : tiff.readUInt16BE(offset);
  const long = (offset: number) => order === 'II' ? tiff.readUInt32LE(offset) : tiff.readUInt32BE(offset);
  const offset = long(4);
  if (short(2) !== 42 || offset < 8 || offset + 2 > tiff.length) return malformed();
  const count = short(offset);
  if (offset + 6 + count * 12 > tiff.length) return malformed();
  let orientation: number | undefined;
  for (let index = 0; index < count; index++) {
    const at = offset + 2 + index * 12;
    if (short(at) !== ORIENTATION) continue;
    if (orientation !== undefined) return malformed();
    orientation = orientationAt(at, short, long);
  }
  return orientation;
}

function byteOrder(tiff: Buffer): string {
  const order = tiff.toString('ascii', 0, 2);
  if (tiff.length < 8 || (order !== 'II' && order !== 'MM')) return malformed();
  return order;
}

function orientationAt(offset: number, short: (offset: number) => number, long: (offset: number) => number): number {
  const value = short(offset + 8);
  if (short(offset + 2) !== 3 || long(offset + 4) !== 1 || value < 1 || value > 8) return malformed();
  return value;
}

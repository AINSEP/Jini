import { promisify } from 'node:util';
import { inflate } from 'node:zlib';
import { malformed } from './exif.js';

const MAX_PIXELS = 32_000_000;
const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** First column, first row, column step and row step of each interlace pass. */
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const;
const WHOLE = [[0, 0, 1, 1]] as const;
const inflateAsync = promisify(inflate);

interface Frame { width: number; height: number; data: Buffer[] }
interface Animation {
  image: Frame;
  frames: Frame[];
  imageIsFrame: boolean;
  declared: number | undefined;
  sequence: number;
}
interface Pass { rows: number; stride: number }
interface Format { bits: number; interlaced: boolean }

function animationControl(animation: Animation, data: Buffer): void {
  if (data.length !== 8 || animation.declared !== undefined || animation.image.data.length > 0) malformed();
  animation.declared = data.readUInt32BE(0) || malformed();
}

function nextSequence(animation: Animation, data: Buffer): void {
  if (data.length < 4 || data.readUInt32BE(0) !== animation.sequence) malformed();
  animation.sequence += 1;
}

function frameRegion(canvas: Frame, data: Buffer): Frame {
  const [width, height, left, top] = [4, 8, 12, 16].map(at => data.readUInt32BE(at)) as [number, number, number, number];
  if (!width || !height || left + width > canvas.width || top + height > canvas.height) return malformed();
  if (data[24]! > 2 || data[25]! > 1) return malformed();
  return { width, height, data: [] };
}

function frameControl(animation: Animation, data: Buffer): void {
  if (animation.declared === undefined || data.length !== 26) malformed();
  nextSequence(animation, data);
  const frame = frameRegion(animation.image, data);
  if (animation.image.data.length > 0) {
    animation.frames.push(frame);
    return;
  }
  // A control before the picture data makes the picture itself the first frame.
  const { width, height } = animation.image;
  if (animation.imageIsFrame || frame.width !== width || frame.height !== height) malformed();
  animation.imageIsFrame = true;
}

function frameData(animation: Animation, data: Buffer): void {
  const frame = animation.frames.at(-1) ?? malformed();
  nextSequence(animation, data);
  frame.data.push(data.subarray(4));
}

function pictureData(animation: Animation, data: Buffer): void {
  if (animation.frames.length > 0) malformed();
  animation.image.data.push(data);
}

const readers: ReadonlyMap<string, (animation: Animation, data: Buffer) => void> = new Map([
  ['acTL', animationControl], ['fcTL', frameControl], ['fdAT', frameData], ['IDAT', pictureData],
]);

/** The container was already checked, so chunk lengths and checksums are sound here. */
function readAnimation(png: Buffer): Animation {
  const image = { width: png.readUInt32BE(16), height: png.readUInt32BE(20), data: [] };
  const animation: Animation = { image, frames: [], imageIsFrame: false, declared: undefined, sequence: 0 };
  for (let start = 8; start < png.length;) {
    const size = png.readUInt32BE(start);
    const type = png.toString('latin1', start + 4, start + 8);
    readers.get(type)?.(animation, png.subarray(start + 8, start + 8 + size));
    start += size + 12;
  }
  return animation;
}

function passes({ width, height }: Frame, { bits, interlaced }: Format): Pass[] {
  return (interlaced ? ADAM7 : WHOLE).map(([x, y, dx, dy]) => {
    const columns = Math.ceil((width - x) / dx);
    const rows = columns > 0 ? Math.max(0, Math.ceil((height - y) / dy)) : 0;
    return { rows, stride: 1 + Math.ceil((columns * bits) / 8) };
  });
}

function assertFilters(pixels: Buffer, layout: Pass[]): void {
  let at = 0;
  for (const { rows, stride } of layout) {
    for (let row = 0; row < rows; row++, at += stride) if (pixels[at]! > 4) malformed();
  }
}

/** The frame must be exactly one compressed stream holding exactly its rows. */
async function assertFrame(frame: Frame, format: Format): Promise<void> {
  const layout = passes(frame, format);
  const size = layout.reduce((total, { rows, stride }) => total + rows * stride, 0);
  const data = Buffer.concat(frame.data);
  const result: unknown = await inflateAsync(data, { info: true, maxOutputLength: size }).catch(() => malformed());
  // `info` changes the result shape, which the Node types do not describe.
  const { buffer, engine } = result as { buffer: Buffer; engine: { bytesWritten: number } };
  if (engine.bytesWritten !== data.length || buffer.length !== size) malformed();
  assertFilters(buffer, layout);
}

/** The decoder reads only an animated PNG's first picture, so the frames are checked here. */
export async function assertPngAnimation(png: Buffer): Promise<void> {
  const animation = readAnimation(png);
  if (animation.declared === undefined) return;
  const { image, frames, imageIsFrame, declared } = animation;
  if (declared !== frames.length + Number(imageIsFrame)) malformed();
  const all = [image, ...frames];
  if (all.reduce((total, { width, height }) => total + width * height, 0) > MAX_PIXELS) malformed();
  const format = { bits: (CHANNELS[png[25]!] ?? malformed()) * png[24]!, interlaced: png[28] === 1 };
  for (const frame of all) await assertFrame(frame, format);
}

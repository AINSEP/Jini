import { promisify } from 'node:util';
import { inflate } from 'node:zlib';
import { malformed } from './errors.js';
import { assertIccProfile } from './icc.js';
import { MAX_PIXELS } from './limits.js';

const MAX_PROFILE_BYTES = 32 * 1024 * 1024;
const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const DEPTHS: Readonly<Record<number, readonly number[]>> = {
  0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16],
};
/** First column, first row, column step and row step of each interlace pass. */
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const;
const WHOLE = [[0, 0, 1, 1]] as const;
const inflateAsync = promisify(inflate);

interface Frame { width: number; height: number; data: Buffer[] }
interface Animation {
  image: Frame;
  frames: Frame[];
  profile?: Buffer;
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
  // The container copier has already replaced the profile name with "icc".
  ['iCCP', (animation, data) => { animation.profile = data.subarray(5); }],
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
  const pixels = await inflateComplete(data, size);
  if (pixels.length !== size) malformed();
  assertFilters(pixels, layout);
}

async function inflateComplete(data: Buffer, maxOutputLength: number): Promise<Buffer> {
  const result: unknown = await inflateAsync(data, { info: true, maxOutputLength }).catch(() => malformed());
  // `info` changes the result shape, which the Node types do not describe.
  const { buffer, engine } = result as { buffer: Buffer; engine: { bytesWritten: number } };
  if (engine.bytesWritten !== data.length) malformed();
  return buffer;
}

function pngFormat(png: Buffer): Format {
  const depth = png[24]!;
  const color = png[25]!;
  if (!DEPTHS[color]?.includes(depth)) return malformed();
  if (png[26] !== 0 || png[27] !== 0 || png[28]! > 1) return malformed();
  return { bits: CHANNELS[color]! * depth, interlaced: png[28] === 1 };
}

/** The decoder reads only an animated PNG's first picture, so the frames are checked here.
 * Validate the complete compressed streams and the retained colour profile. */
export async function assertPngImageData(png: Buffer): Promise<void> {
  const animation = readAnimation(png);
  if (animation.profile) assertIccProfile(await inflateComplete(animation.profile, MAX_PROFILE_BYTES));
  const { image, frames, imageIsFrame, declared } = animation;
  if (declared !== undefined && declared !== frames.length + Number(imageIsFrame)) malformed();
  const all = [image, ...frames];
  if (all.reduce((total, { width, height }) => total + width * height, 0) > MAX_PIXELS) malformed();
  if (!image.width || !image.height) malformed();
  const format = pngFormat(png);
  for (const frame of all) await assertFrame(frame, format);
}

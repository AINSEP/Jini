const RIFF = 0x52494646;
const WAVE = 0x57415645;
const FMT = 0x666d7420;
const DATA = 0x64617461;

type WaveChunk = { offset: number; size: number };

function hasWaveHeader(view: DataView): boolean {
  return view.getUint32(0) === RIFF && view.getUint32(4, true) === view.byteLength - 8
    && view.getUint32(8) === WAVE;
}

function readWaveChunks(view: DataView): Map<number, WaveChunk> | undefined {
  const chunks = new Map<number, WaveChunk>();
  for (let at = 12; at < view.byteLength;) {
    const offset = at + 8;
    if (offset > view.byteLength) return undefined;
    const tag = view.getUint32(at);
    const size = view.getUint32(at + 4, true);
    // The length is uint32 and the RIFF header bounds the entire view to uint32 + 8.
    at = offset + size + (size % 2);
    if (at > view.byteLength) return undefined;
    if (tag !== FMT && tag !== DATA) continue;
    if (chunks.has(tag)) return undefined;
    chunks.set(tag, { offset, size });
  }
  return chunks;
}

function monoPcmSampleRate(view: DataView, { offset, size }: WaveChunk): number | undefined {
  if (size < 16) return undefined;
  const sampleRate = view.getUint32(offset + 4, true);
  if (sampleRate < 8000 || sampleRate > 96000) return undefined;
  if (view.getUint16(offset, true) !== 1 || view.getUint16(offset + 2, true) !== 1) return undefined;
  if (view.getUint32(offset + 8, true) !== sampleRate * 2) return undefined;
  if (view.getUint16(offset + 12, true) !== 2 || view.getUint16(offset + 14, true) !== 16) return undefined;
  return sampleRate;
}

function checkLimit(limit: number): void {
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError('WAV limits must be positive safe integers.');
}

function requiredWaveChunks(view: DataView) {
  if (!hasWaveHeader(view)) return undefined;
  const chunks = readWaveChunks(view);
  const format = chunks?.get(FMT);
  const data = chunks?.get(DATA);
  if (!format || !data) return undefined;
  return { format, data };
}

/** Validate a complete mono PCM16 WAV and report sample offsets relative to the supplied view. */
export function validateMonoPcmWav({ bytes, maxBytes, maxDurationMs }: {
  bytes: Uint8Array; maxBytes: number; maxDurationMs: number;
}):
  | { ok: true; sampleRate: number; frames: number; dataOffset: number; dataBytes: number }
  | { ok: false; reason: 'size' | 'container' | 'format' | 'duration' } {
  checkLimit(maxBytes);
  checkLimit(maxDurationMs);
  if (bytes.byteLength < 46 || bytes.byteLength > maxBytes) return { ok: false, reason: 'size' };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks = requiredWaveChunks(view);
  if (!chunks) return { ok: false, reason: 'container' };
  const { format, data } = chunks;
  const sampleRate = monoPcmSampleRate(view, format);
  if (sampleRate === undefined || data.size === 0 || data.size % 2 !== 0) return { ok: false, reason: 'format' };
  const frames = data.size / 2;
  if (BigInt(frames) * 1000n > BigInt(maxDurationMs) * BigInt(sampleRate)) return { ok: false, reason: 'duration' };
  return { ok: true, sampleRate, frames, dataOffset: data.offset, dataBytes: data.size };
}

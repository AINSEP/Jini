import { describe, expect, it } from 'vitest';
import { encodeMonoWav } from '../../macos/desktop/pcm-wav-encoder.js';
import { validateMonoPcmWav } from '../../index.js';

const limits = { maxBytes: 2 * 1024 * 1024, maxDurationMs: 12_000 };
const validate = (bytes: Uint8Array) => validateMonoPcmWav({ bytes, ...limits });
const wav = (frames: number, sampleRate = 8000) => encodeMonoWav({ samples: new Float32Array(frames), sampleRate });
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const paddedUnknownChunk = Uint8Array.of(74, 85, 78, 75, 1, 0, 0, 0, 9, 0); // JUNK, size 1, one pad.

function riff(...chunks: Uint8Array[]): Uint8Array {
  const header = wav(1).subarray(0, 12);
  const bytes = new Uint8Array(12 + chunks.reduce((size, chunk) => size + chunk.length, 0));
  bytes.set(header);
  let offset = 12;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  viewOf(bytes).setUint32(4, bytes.length - 8, true);
  return bytes;
}

describe('validateMonoPcmWav', () => {
  it('accepts the encoder output including the minimum length and reports view-relative offsets', () => {
    const audio = encodeMonoWav({ samples: [-1], sampleRate: 16000 });
    const padded = new Uint8Array(audio.length + 10).fill(0xff);
    padded.set(audio, 3);
    const bytes = padded.subarray(3, 3 + audio.length);
    expect(validateMonoPcmWav({ bytes, ...limits, maxBytes: 46 }))
      .toEqual({ ok: true, sampleRate: 16000, frames: 1, dataOffset: 44, dataBytes: 2 });
    expect(viewOf(bytes).getInt16(44, true)).toBe(-32768);
  });

  it('accepts exactly 12 seconds and rejects one frame over', () => {
    expect(validate(wav(96_000))).toEqual({ ok: true, sampleRate: 8000, frames: 96_000, dataOffset: 44, dataBytes: 192_000 });
    expect(validate(wav(96_001))).toEqual({ ok: false, reason: 'duration' });
    expect(validateMonoPcmWav({ bytes: wav(1), ...limits, maxDurationMs: Number.MAX_SAFE_INTEGER }))
      .toEqual({ ok: true, sampleRate: 8000, frames: 1, dataOffset: 44, dataBytes: 2 });
  });

  it('accepts reordered chunks and skips a correctly padded unknown chunk', () => {
    const audio = wav(1, 96000);
    expect(validate(riff(audio.subarray(36), paddedUnknownChunk, audio.subarray(12, 36))))
      .toEqual({ ok: true, sampleRate: 96000, frames: 1, dataOffset: 20, dataBytes: 2 });
  });

  it('rejects duplicate or missing required chunks and missing padding', () => {
    const audio = wav(1);
    const fmt = audio.subarray(12, 36);
    const data = audio.subarray(36);
    for (const bytes of [
      riff(fmt, data, fmt),
      riff(fmt, data, data),
      riff(fmt, paddedUnknownChunk),
      riff(fmt, data, paddedUnknownChunk.subarray(0, -1)),
    ]) {
      expect(validate(bytes)).toEqual({ ok: false, reason: 'container' });
    }
  });

  it('rejects forged RIFF and chunk lengths', () => {
    const riffLength = wav(1);
    const chunkLength = wav(1);
    viewOf(riffLength).setUint32(4, 0xffffffff, true);
    viewOf(chunkLength).setUint32(40, 0xffffffff, true);
    expect(validate(riffLength)).toEqual({ ok: false, reason: 'container' });
    expect(validate(chunkLength)).toEqual({ ok: false, reason: 'container' });
  });

  it.each([
    { offset: 20, value: 3 }, { offset: 22, value: 2 }, { offset: 28, value: 42 },
    { offset: 32, value: 4 }, { offset: 34, value: 8 },
  ])('rejects an unsupported PCM field at offset $offset', ({ offset, value }) => {
    const bytes = wav(1);
    viewOf(bytes).setUint16(offset, value, true);
    expect(validate(bytes)).toEqual({ ok: false, reason: 'format' });
  });

  it('rejects out-of-range rates and odd or empty sample data', () => {
    const odd = wav(1);
    viewOf(odd).setUint32(40, 1, true); // The second byte is padding.
    const empty = wav(0);
    expect(validate(wav(1, 7999))).toEqual({ ok: false, reason: 'format' });
    expect(validate(wav(1, 96001))).toEqual({ ok: false, reason: 'format' });
    expect(validate(odd)).toEqual({ ok: false, reason: 'format' });
    expect(validate(riff(empty.subarray(12), paddedUnknownChunk))).toEqual({ ok: false, reason: 'format' });
  });

  it('checks limits first and reports both undersized and oversized views', () => {
    const empty = new Uint8Array(0);
    expect(() => validateMonoPcmWav({ bytes: empty, ...limits, maxBytes: 0 })).toThrow(RangeError);
    expect(() => validateMonoPcmWav({ bytes: empty, ...limits, maxDurationMs: Infinity })).toThrow(RangeError);
    expect(validate(wav(0))).toEqual({ ok: false, reason: 'size' });
    expect(validateMonoPcmWav({ bytes: wav(2), ...limits, maxBytes: 46 })).toEqual({ ok: false, reason: 'size' });
  });
});

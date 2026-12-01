import { describe, expect, it } from 'vitest';
import { renderStub } from '../stub.js';
import type { RenderContext } from '../types.js';

function baseCtx(overrides: Partial<RenderContext> = {}): RenderContext {
  return {
    surface: 'image',
    model: 'unreleased-model',
    wireModel: 'unreleased-model',
    prompt: 'a red bicycle',
    aspect: '1:1',
    length: undefined,
    duration: undefined,
    voice: '',
    audioKind: undefined,
    language: '',
    loop: false,
    promptInfluence: undefined,
    imageRef: null,
    imageRefs: [],
    requestInit: {},
    speechFormat: 'mp3',
    onProgress: undefined,
    ...overrides,
  };
}

describe('renderStub', () => {
    it('returns a 1x1 PNG placeholder for the image surface', async () => {
        const result = await renderStub({ ctx: baseCtx(), providerId: 'some-provider', integrated: true });
        expect(result.suggestedExt).toBe('.png');
        // PNG magic bytes
        expect(result.bytes.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        expect(result.providerNote).toContain('stub-image');
    });
    it('notes "integration pending" when the provider is not integrated', async () => {
        const result = await renderStub({ ctx: baseCtx(), providerId: 'unintegrated-vendor', integrated: false });
        expect(result.providerNote).toContain("provider 'unintegrated-vendor' integration pending");
    });
    it('returns minimal MP4 container bytes for the video surface', async () => {
        const result = await renderStub({ ctx: baseCtx({ surface: 'video', length: 8 }), providerId: 'p', integrated: true });
        expect(result.suggestedExt).toBe('.mp4');
        expect(result.providerNote).toContain('length=8s');
    });
    it('notes length=?s when no length was requested', async () => {
        const result = await renderStub({ ctx: baseCtx({ surface: 'video', length: undefined }), providerId: 'p', integrated: true });
        expect(result.providerNote).toContain('length=?s');
    });
    it('returns silent WAV bytes when speechFormat is wav', async () => {
        const result = await renderStub({ ctx: baseCtx({ surface: 'audio', audioKind: 'speech', speechFormat: 'wav', duration: 5 }), providerId: 'p', integrated: true });
        expect(result.suggestedExt).toBe('.wav');
        expect(result.bytes.subarray(0, 4).toString('ascii')).toBe('RIFF');
        // REGRESSION: fails if native WAV tags are written at offset zero.
        expect(result.bytes.subarray(8, 12).toString('ascii')).toBe('WAVE');
        expect(result.bytes.subarray(12, 16).toString('ascii')).toBe('fmt ');
        expect(result.bytes.subarray(36, 40).toString('ascii')).toBe('data');
        expect(result.bytes.readUInt32LE(40)).toBe(result.bytes.length - 44);
        expect(result.providerNote).toContain('duration=5s');
    });
    it('notes duration=?s for the wav stub when no duration was requested', async () => {
        const result = await renderStub({ ctx: baseCtx({ surface: 'audio', audioKind: 'speech', speechFormat: 'wav', duration: undefined }), providerId: 'p', integrated: true });
        expect(result.providerNote).toContain('duration=?s');
    });
    it('returns mp3 bytes by default for the audio surface', async () => {
        const result = await renderStub({ ctx: baseCtx({ surface: 'audio', audioKind: 'music', voice: 'nova' }), providerId: 'p', integrated: true });
        expect(result.suggestedExt).toBe('.mp3');
        expect(result.providerNote).toContain('voice=nova');
    });
    it('notes voice=- and duration=?s for the mp3 stub when neither was requested', async () => {
        const result = await renderStub({ ctx: baseCtx({ surface: 'audio', audioKind: 'music', voice: '', duration: undefined }), providerId: 'p', integrated: true });
        expect(result.providerNote).toContain('voice=-');
        expect(result.providerNote).toContain('duration=?s');
    });
});

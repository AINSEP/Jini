import { describe, expect, it, vi } from 'vitest';
import { createDeepgramTranscriptionProvider } from '../deepgram.js';

const recording = { connectionRef: 'recording-workspace', mimeType: 'audio/x-wav', bytes: new Uint8Array([1, 2, 3]) };
const channels = [{ alternatives: [{ transcript: 'Hello' }] }];

function fixture(response: Response) {
  const resolveToken = vi.fn(async () => 'scoped-fixture-token');
  const fetch = vi.fn<typeof globalThis.fetch>(async () => response);
  return { ...createDeepgramTranscriptionProvider({ resolveToken, fetch }), resolveToken, fetch };
}

describe('prerecorded transcription provider', () => {
  it('uses the scoped token and returns timestamped, diarized segments', async () => {
    const provider = fixture(Response.json({ results: { channels, utterances: [
      { start: 0.05, end: 1.26, transcript: 'Hello', speaker: 0 },
      { start: 1.3, end: 1.3, transcript: 'Bye' },
    ] } }));
    await expect(provider.transcribe(recording)).resolves.toEqual({ segments: [
      { startMs: 50, endMs: 1260, text: 'Speaker 1: Hello' }, { startMs: 1300, endMs: 1301, text: 'Bye' },
    ] });
    expect(provider.resolveToken).toHaveBeenCalledExactlyOnceWith({ connectionRef: 'recording-workspace' });
    const [url, options] = provider.fetch.mock.calls[0]!;
    expect(new URL(String(url)).searchParams.get('diarize')).toBe('true');
    expect(options?.redirect).toBe('error');
    expect(options?.headers).toEqual({ Authorization: 'Token scoped-fixture-token', 'Content-Type': 'audio/wav' });
    expect(new Uint8Array(await (options?.body as Blob).arrayBuffer())).toEqual(recording.bytes);
  });

  it('distinguishes silent audio from speech missing required timestamps', async () => {
    const silent = fixture(Response.json({ results: { channels: [{ alternatives: [{ transcript: '' }] }] } }));
    await expect(silent.transcribe(recording)).resolves.toEqual({ segments: [] });
    const untimed = fixture(Response.json({ results: { channels } }));
    await expect(untimed.transcribe(recording)).rejects.toThrow('speech without timestamps');
  });

  it('rejects unsupported recordings and aborts before resolving credentials', async () => {
    const provider = fixture(Response.json({}));
    await expect(provider.transcribe({ ...recording, mimeType: 'text/plain' })).rejects.toThrow('supported audio');
    await expect(provider.transcribe({ ...recording, signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
    expect(provider.resolveToken).toHaveBeenCalledTimes(0);
    expect(provider.fetch).toHaveBeenCalledTimes(0);
  });

  it('retains the response code when discarding a failed response body also fails', async () => {
    const body = new ReadableStream({ cancel: () => { throw new Error('private detail'); } });
    const provider = fixture(new Response(body, { status: 429 }));
    await expect(provider.transcribe(recording)).rejects.toMatchObject({
      code: 'TRANSCRIPTION_HTTP_429',
      status: 429,
      message: 'The transcription service is rate limiting requests.',
    });
  });

  it('preserves the response size error when cancelling the reader fails', async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(16 * 1024 * 1024 + 1)); },
      cancel() { throw new Error('private detail'); },
    });
    const provider = fixture(new Response(body));
    await expect(provider.transcribe(recording)).rejects.toThrow('The transcript response is too large.');
  });

  it('maps provider errors without returning their body', async () => {
    const provider = fixture(new Response('private data', { status: 429 }));
    await expect(provider.transcribe(recording)).rejects.toThrow('The transcription service is rate limiting requests.');
  });
});

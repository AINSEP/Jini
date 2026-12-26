import { expect, it, vi } from 'vitest';
import { createOpenAITranscriptionProvider } from '../openai.js';

const request = { bytes: Uint8Array.of(1, 2, 3), mimeType: 'audio/webm;codecs=opus' };

it('uploads captured audio with a host credential and returns the transcript', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ text: 'Hello' }));
  const provider = createOpenAITranscriptionProvider({ fetch, resolveToken: async () => 'test-token' });
  await expect(provider.transcribe(request)).resolves.toMatchObject({ text: 'Hello' });
  const [url, init] = fetch.mock.calls[0]!;
  expect(url).toBe('https://api.openai.com/v1/audio/transcriptions');
  expect(init).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer test-token' } });
  const form = init?.body as FormData;
  expect(form.get('model')).toBe('gpt-4o-mini-transcribe');
  const file = form.get('file') as File;
  expect(file.name).toBe('recording.webm');
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(request.bytes);
});

it('reports HTTP errors without exposing response text', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response('private text', { status: 429 }));
  const provider = createOpenAITranscriptionProvider({ fetch, resolveToken: async () => 'test-token' });
  await expect(provider.transcribe(request)).rejects.toThrow(/^Transcription failed \(HTTP 429\)\.$/);
});

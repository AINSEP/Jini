import type { EncodedAudioTranscriptionRequest, TranscriptionResult } from '../contracts/speech-transcription.js';

const endpoint = 'https://api.openai.com/v1/audio/transcriptions';
const maxUploadBytes = 25_000_000;
const maxResponseBytes = 1024 * 1024;
const extensions: ReadonlyMap<string, string> = new Map([
  ['audio/mpeg', 'mp3'], ['audio/mp4', 'm4a'], ['audio/x-m4a', 'm4a'],
  ['audio/wav', 'wav'], ['audio/x-wav', 'wav'], ['audio/webm', 'webm'],
  ['video/webm', 'webm'], ['video/mp4', 'mp4'],
]);

export interface OpenAITranscriptionOptions {
  resolveToken(): Promise<string>;
  fetch: typeof fetch;
  model?: string;
}

function multipart({ bytes, mimeType }: EncodedAudioTranscriptionRequest, model: string): FormData {
  const type = mimeType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  const extension = extensions.get(type);
  if (!extension || bytes.byteLength === 0 || bytes.byteLength > maxUploadBytes) {
    throw new Error('Choose a supported recording up to 25 MB.');
  }
  const body = new FormData();
  body.set('file', new Blob([Uint8Array.from(bytes)], { type }), `recording.${extension}`);
  body.set('model', model);
  body.set('response_format', 'json');
  return body;
}

async function readTranscript(response: Response): Promise<string> {
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => undefined);
    // Error bodies can contain recording details or transcript text.
    throw new Error(`Transcription failed (HTTP ${response.status}).`);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxResponseBytes) throw new Error('The transcript response is too large.');
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return parseTranscript(Buffer.concat(chunks).toString('utf8'));
}

function parseTranscript(json: string): string {
  try {
    const payload = JSON.parse(json) as { text?: unknown } | null;
    if (typeof payload?.text === 'string') return payload.text;
  } catch {
    // Parsing errors may contain fragments of the response.
  }
  throw new Error('The transcription service returned unreadable data.');
}

/** Creates a server-side adapter. The host supplies the credential lookup and transport. */
export function createOpenAITranscriptionProvider(options: OpenAITranscriptionOptions) {
  return {
    async transcribe(request: EncodedAudioTranscriptionRequest & { signal?: AbortSignal }): Promise<TranscriptionResult> {
      const started = performance.now();
      const deadline = AbortSignal.timeout(165_000);
      const signal = request.signal ? AbortSignal.any([request.signal, deadline]) : deadline;
      signal.throwIfAborted();
      const body = multipart(request, options.model ?? 'gpt-4o-mini-transcribe');
      const token = await options.resolveToken();
      signal.throwIfAborted();
      if (!token) throw new Error('Connect a transcription service token first.');
      const response = await options.fetch(endpoint, {
        method: 'POST', redirect: 'error', signal, body,
        headers: { Authorization: `Bearer ${token}` },
      });
      return { text: await readTranscript(response), elapsedMs: performance.now() - started };
    },
  };
}

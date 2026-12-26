/** Optional diarized transcription over the provider's prerecorded-audio API. */
import type { EncodedAudioTranscriptionRequest } from '../contracts/speech-transcription.js';

const endpoint = 'https://api.deepgram.com/v1/listen?model=nova-3&smart_format=true&utterances=true&diarize=true';
const maxUpload = 100 * 1024 * 1024;
const maxResponse = 16 * 1024 * 1024;
const aliases: Readonly<Record<string, string>> = Object.freeze({ 'audio/x-m4a': 'audio/mp4', 'audio/x-wav': 'audio/wav' });

export interface DeepgramTranscriptionOptions {
  resolveToken(required: { connectionRef: string }): Promise<string>;
  fetch: typeof fetch;
}

export interface DeepgramTranscriptionRequest extends EncodedAudioTranscriptionRequest {
  connectionRef: string;
  signal?: AbortSignal;
}

export interface DeepgramTranscriptSegment {
  startMs: number;
  endMs: number;
  text: string;
}

type Utterance = { start: number; end: number; transcript: string; speaker?: number };
type TranscriptPayload = {
  results?: {
    channels?: { alternatives?: { transcript?: string }[] }[];
    utterances?: Utterance[];
  };
};

function requestBody({ bytes, mimeType }: EncodedAudioTranscriptionRequest): Blob {
  // Only host-authorized bytes cross this boundary. No caller-controlled paths or URLs.
  if (!/^(?:audio|video)\/[a-z0-9.+-]+$/u.test(mimeType) || !bytes.byteLength || bytes.byteLength > maxUpload) {
    throw new Error('Choose a supported audio or video recording up to 100 MiB.');
  }
  return new Blob([Uint8Array.from(bytes)], { type: aliases[mimeType] ?? mimeType });
}

const statusErrors: Readonly<Record<number, string>> = Object.freeze({
  400: 'The transcription service could not decode this recording.',
  401: 'The transcription service rejected the connection token.',
  403: 'The transcription service rejected the connection token.',
  413: 'The transcription service rejected the recording size.',
  415: 'The transcription service could not decode this recording.',
  422: 'The transcription service could not decode this recording.',
  429: 'The transcription service is rate limiting requests.',
});

class TranscriptionResponseError extends Error {
  readonly code: string;

  constructor(readonly status: number) {
    super(statusErrors[status] ?? 'The transcription service could not complete the request.');
    this.name = 'TranscriptionResponseError';
    this.code = `TRANSCRIPTION_HTTP_${status}`;
  }
}

async function readPayload(response: Response): Promise<TranscriptPayload> {
  // Keep provider bodies out of errors because they may contain audio metadata or transcripts.
  if (!response.ok) {
    // A failed cancellation must not replace the status already returned by the service.
    await response.body?.cancel().catch(() => undefined);
    throw new TranscriptionResponseError(response.status);
  }
  if (!response.body) throw new Error('The transcription service returned no response body.');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxResponse) throw new Error('The transcript response is too large.');
      chunks.push(value);
    }
  } finally {
    // Cleanup must preserve the original read or size failure.
    await reader.cancel().catch(() => undefined);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as TranscriptPayload;
  } catch {
    throw new Error('The transcription service returned unreadable data.');
  }
}

function segment({ start, end, transcript, speaker }: Utterance): DeepgramTranscriptSegment {
  if (!Number.isFinite(start) || !Number.isFinite(end) || typeof transcript !== 'string' || !transcript.trim()) {
    throw new Error('The transcription service returned an invalid utterance.');
  }
  const startMs = Math.round(start * 1000);
  // Keep the interval nonempty even when both times round to the same millisecond.
  const endMs = Math.max(startMs + 1, Math.round(end * 1000));
  const hasSpeaker = speaker !== undefined && Number.isSafeInteger(speaker) && speaker >= 0;
  return { startMs, endMs, text: hasSpeaker ? `Speaker ${speaker + 1}: ${transcript}` : transcript };
}

function segmentsFrom({ results }: TranscriptPayload): DeepgramTranscriptSegment[] {
  const channels = results?.channels;
  if (!Array.isArray(channels) || channels.length === 0) {
    throw new Error('The transcription service returned no channels.');
  }
  if (Array.isArray(results?.utterances) && results.utterances.length > 0) {
    return results.utterances.map(segment);
  }
  // Silence is a valid empty result. Spoken text without timestamps cannot form segments.
  if (channels.some(channel => channel.alternatives?.some(alternative => alternative.transcript?.trim()))) {
    throw new Error('The transcription service returned speech without timestamps.');
  }
  return [];
}

/** Supply the host's credential lookup and HTTP transport. Both are resolved per request. */
export function createDeepgramTranscriptionProvider(options: DeepgramTranscriptionOptions) {
  return {
    async transcribe(request: DeepgramTranscriptionRequest): Promise<{ segments: DeepgramTranscriptSegment[] }> {
      const body = requestBody(request);
      const timeout = AbortSignal.timeout(165_000);
      const signal = request.signal ? AbortSignal.any([request.signal, timeout]) : timeout;
      signal.throwIfAborted();
      const token = await options.resolveToken({ connectionRef: request.connectionRef });
      if (!token) throw new Error('Connect a transcription service token first.');
      signal.throwIfAborted();
      const response = await options.fetch(endpoint, {
        method: 'POST', redirect: 'error', signal, body,
        headers: { Authorization: `Token ${token}`, 'Content-Type': body.type },
      });
      return { segments: segmentsFrom(await readPayload(response)) };
    },
  };
}

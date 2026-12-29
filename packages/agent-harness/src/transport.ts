import { createStreamingRedactor } from '@jini-ai/core/redaction';

function redact(text: string, key: string): string {
  return text.replaceAll(key, '[redacted]');
}

function scrubStream(body: ReadableStream<Uint8Array>, key: string) {
  const escaped = JSON.stringify(key).slice(1, -1);
  const scrubber = createStreamingRedactor({
    policy: 'exact-only', exactSecrets: [key, escaped], maxHold: Math.max(key.length, escaped.length) + 2,
  });
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      controller.enqueue(encoder.encode(scrubber.push(decoder.decode(chunk, { stream: true }))));
    },
    flush(controller) {
      controller.enqueue(encoder.encode(scrubber.push(decoder.decode()) + scrubber.flush()));
    },
  }));
}

export function safeResponse(response: Response, key: string): Response {
  const headers = new Headers();
  for (const [name, value] of response.headers) {
    if (!name.includes(key)) headers.set(name, redact(value, key));
  }
  // Fetch has already decoded the wire body. The scrubbed byte length can also change.
  headers.delete('content-encoding');
  headers.delete('content-length');
  const body = response.body && scrubStream(response.body, key);
  return new Response(body, { status: response.status, statusText: redact(response.statusText, key), headers });
}

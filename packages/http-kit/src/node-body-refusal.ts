import type { ServerResponse } from 'node:http';
import { finished } from 'node:stream/promises';
import { jsonErrorResponse } from '@jini-ai/core/contracts/server';
import type { ByteBodyResult } from './node-body.js';
import { sendWebResponse } from './node-response.js';

const tooLargeError = { code: 'PAYLOAD_TOO_LARGE', message: 'Request body exceeds the byte limit for this route.' };
const interruptedError = { code: 'BAD_REQUEST', message: 'Request body ended before it was received in full.' };
const encodingError = { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Use identity encoding for the request body.' };

export function bodyRefusal(reason: Extract<ByteBodyResult, { ok: false }>['reason']): Response {
  switch (reason) {
    case 'too-large': return jsonErrorResponse({ error: tooLargeError });
    case 'unsupported-encoding': return jsonErrorResponse({ error: encodingError });
    // The server error-code map has no timeout entry. Keep its JSON envelope and set the status here.
    case 'timeout': {
      const { body, headers } = jsonErrorResponse({ error: { code: 'REQUEST_TIMEOUT', message: 'Request body did not arrive before the deadline.' } });
      return new Response(body, { status: 408, headers });
    }
    default: return jsonErrorResponse({ error: interruptedError });
  }
}

/** Reply to an inbound byte read failure after route admission. Node closes the connection after flushing. */
export async function sendBoundedBodyRefusal(
  { res, failure }: { res: ServerResponse; failure: Extract<ByteBodyResult, { ok: false }> },
  { headOnly = false }: { headOnly?: boolean } = {},
): Promise<void> {
  // A disconnected peer or committed response cannot receive a new status and envelope.
  if (res.destroyed || res.socket?.destroyed || res.headersSent || res.writableEnded) return;
  const completion = finished(res, { cleanup: true }).catch(() => undefined);
  // Keep the deadline through finish or peer close, including writes buffered by Node.
  const deadline = setTimeout(() => res.destroy(), 5_000);
  try {
    await sendWebResponse({ response: bodyRefusal(failure.reason), res }, { closeOnError: true, headOnly });
  } finally {
    await completion;
    clearTimeout(deadline);
  }
}

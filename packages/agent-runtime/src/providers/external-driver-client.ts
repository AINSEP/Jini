import type { ExternalDriverTurn } from './external-driver.js';
import { ExternalDriverError, type ExternalDriverReply } from './external-driver-protocol.js';

export interface ExternalDriverConnection {
  readonly url: string;
  readonly token: string;
}

export interface ExternalDriverClient {
  nextTurn(): Promise<ExternalDriverTurn | null>;
  reply(turnId: string, reply: ExternalDriverReply): Promise<void>;
}

function loopbackOrigin(url: string): string {
  const parsed = new URL(url);
  // The per-run token may only be sent to the literal address used by the listener.
  if (parsed.hostname !== '127.0.0.1' || parsed.protocol !== 'http:' || !parsed.port
    || parsed.href !== `${parsed.origin}/`) {
    throw new ExternalDriverError('request-refused');
  }
  return parsed.origin;
}

function checkStatus(status: number, expected: number): void {
  if (status === expected) return;
  switch (status) {
    case 400: throw new ExternalDriverError('malformed-reply');
    case 401: throw new ExternalDriverError('bad-token');
    case 404: throw new ExternalDriverError('turn-not-found');
    default: throw new ExternalDriverError('request-refused');
  }
}

/** Typed polling client for a driver process given a host-issued connection over private IPC. */
export function createExternalDriverClient(
  { url, token }: ExternalDriverConnection,
  { signal, fetchImpl = globalThis.fetch }: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): ExternalDriverClient {
  const origin = loopbackOrigin(url);
  const send = (path: string, init: RequestInit = {}) => fetchImpl(`${origin}${path}`, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: signal ?? null,
  });
  return {
    async nextTurn() {
      const response = await send('/turns/next');
      if (response.status === 204) return null;
      checkStatus(response.status, 200);
      return await response.json() as ExternalDriverTurn;
    },
    async reply(turnId, reply) {
      const response = await send(`/turns/${encodeURIComponent(turnId)}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(reply),
      });
      checkStatus(response.status, 204);
    },
  };
}

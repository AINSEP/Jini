import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { readJsonBody } from '@jini-ai/core/contracts/server';
import { ExternalDriverError, parseDriverReply, type ExternalDriverErrorCode, type ExternalDriverReply } from './external-driver-protocol.js';

export interface PendingTurn {
  readonly turnId: string;
  readonly body: string;
  fulfill(reply: ExternalDriverReply): void;
  fail(error: ExternalDriverError): void;
}

function send(res: ServerResponse, status: number, body?: string): void {
  // An aborted driver connection has no peer to receive a response.
  if (res.destroyed) return;
  res.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json',
    'X-Content-Type-Options': 'nosniff',
    Connection: 'close',
  }).end(body);
}

function refuse(res: ServerResponse, status: number, code: ExternalDriverErrorCode): void {
  send(res, status, JSON.stringify({ error: code }));
}

function validToken(header: string | undefined, token: string): boolean {
  const actual = Buffer.from(header ?? '');
  const expected = Buffer.from(`Bearer ${token}`);
  // The public bearer length is fixed and the native comparison requires matching lengths.
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function readReply(req: IncomingMessage): Promise<ExternalDriverReply | undefined> {
  const headers = new Headers();
  for (const name of ['content-type', 'content-length', 'content-encoding']) {
    const value = req.headers[name];
    if (typeof value === 'string') headers.set(name, value);
  }

  try {
    const request = new Request('http://127.0.0.1', {
      method: 'POST', headers, body: Readable.toWeb(req) as ReadableStream<Uint8Array>, duplex: 'half',
    } as RequestInit);
    const result = await readJsonBody({ request });
    return result.ok ? parseDriverReply(result.value) : undefined;
  } catch {
    // Interrupted streams and invalid HTTP body headers cannot supply a complete reply.
    return undefined;
  }
}

async function postReply(req: IncomingMessage, res: ServerResponse, turns: { pending: PendingTurn | undefined }): Promise<void> {
  const turn = turns.pending;
  if (!turn || req.url !== `/turns/${turn.turnId}/reply`) return refuse(res, 404, 'turn-not-found');
  const reply = await readReply(req);
  // Another POST, cancellation, or the deadline can settle the slot while this body is streaming.
  if (turns.pending !== turn) return refuse(res, 404, 'turn-not-found');
  if (!reply) {
    turn.fail(new ExternalDriverError('malformed-reply'));
    return refuse(res, 400, 'malformed-reply');
  }
  turn.fulfill(reply);
  return send(res, 204);
}

export async function handleDriverRequest({ req, res, token, host, turns }: {
  req: IncomingMessage; res: ServerResponse; token: string; host: string; turns: { pending: PendingTurn | undefined };
}): Promise<void> {
  // Only the literal listener address is accepted, including when DNS points a foreign host at loopback.
  if (req.headers.host !== host) return refuse(res, 403, 'request-refused');
  if (!validToken(req.headers.authorization, token)) return refuse(res, 401, 'bad-token');
  if (req.method === 'GET' && req.url === '/turns/next') {
    const turn = turns.pending;
    return send(res, turn ? 200 : 204, turn?.body);
  }
  if (req.method === 'POST') return postReply(req, res, turns);
  return refuse(res, 404, 'request-refused');
}

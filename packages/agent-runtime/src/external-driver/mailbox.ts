import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Call } from './tools.js';

interface Reply { step: string; text?: string; calls?: Call[] }
interface Step { runId: string; messages: unknown[]; tools: unknown[]; results: unknown[] }

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validCall(value: unknown): value is Call {
  return record(value) && typeof value.name === 'string' && !!value.name.trim() && record(value.input);
}

function validReply(value: unknown): value is Reply {
  if (!record(value) || typeof value.step !== 'string') return false;
  if (value.text !== undefined && typeof value.text !== 'string') return false;
  if (value.calls === undefined) return Boolean(value.text?.trim());
  return validBatch(value.calls);
}

function validBatch(calls: unknown): calls is Call[] {
  return Array.isArray(calls) && calls.length > 0 && calls.length <= 32 && calls.every(validCall);
}

async function readReply(req: IncomingMessage): Promise<Reply> {
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 1024 * 1024) throw new Error('Oversized reply');
    chunks.push(chunk);
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!validReply(value)) throw new Error('Invalid reply');
  return value;
}

function send(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' });
  res.end(JSON.stringify(value));
}

/** Single writer per step. Reads are repeatable so a dropped poll cannot lose a turn. */
export function mailbox(token: string) {
  const polls = new Set<ServerResponse>();
  let current: (Step & { step: string }) | undefined;
  let accept: ((reply: Reply) => void) | undefined;
  let previous: string | undefined;

  function poll(res: ServerResponse): void {
    if (current) return send(res, 200, current);
    if (polls.size >= 8) return send(res, 429, { error: 'busy' });
    polls.add(res);
    const timer = setTimeout(() => {
      polls.delete(res);
      send(res, 200, { pending: true });
    }, 20_000);
    res.once('close', () => { clearTimeout(timer); polls.delete(res); });
  }

  async function submit(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const reply = await readReply(req);
    if (!accept || current?.step !== reply.step) return send(res, 409, { error: 'stale_step' });
    const resolve = accept;
    previous = reply.step;
    current = undefined;
    accept = undefined;
    send(res, 202, { accepted: true, step: reply.step });
    resolve(reply);
  }

  function handle(req: IncomingMessage, res: ServerResponse): void {
    if (req.headers.authorization !== 'Bearer ' + token || req.headers.origin) return send(res, 403, { error: 'forbidden' });
    if (req.method === 'GET' && req.url === '/next') return poll(res);
    if (req.method === 'GET' && previous && req.url === '/result/' + previous) return poll(res);
    if (req.method === 'POST' && req.url === '/reply') {
      void submit(req, res).catch(() => send(res, 400, { error: 'invalid_reply' }));
      return;
    }
    send(res, 404, { error: 'unknown_request' });
  }

  function next(step: Step): Promise<Reply> {
    current = { ...step, step: randomUUID() };
    for (const res of polls) send(res, 200, current);
    polls.clear();
    return new Promise(resolve => { accept = resolve; });
  }
  return { handle, next };
}

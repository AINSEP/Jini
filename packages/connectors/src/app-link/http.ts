import { request, type IncomingMessage, type ServerResponse, type Server, type RequestListener } from 'node:http';
import { once } from 'node:events';
import type { Registry } from './records.js';

export type AppDaemon = { createServer(listener: RequestListener): Server };
export const host = '127.0.0.1';

export async function listen(daemon: AppDaemon, handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>) {
  const server = daemon.createServer((req, res) => {
    if (req.headers.origin || req.method !== 'POST' || req.headers['content-type'] !== 'application/json') {
      res.writeHead(403).end();
      return;
    }
    void handle(req, res).catch(() => {
      if (res.headersSent) res.destroy();
      else res.writeHead(403).end();
    });
  });
  server.listen(0, host);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string' || address.address !== host) {
    server.close();
    throw new Error('App link requires loopback');
  }
  return { port: address.port, close() {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    return closed.then(() => {});
  } };
}

export async function json(stream: IncomingMessage, limit = 16384): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    limit -= chunk.length;
    if (limit < 0) throw new Error('App message too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

export function endpoint(records: Registry, peer: string) {
  const record = records.get(peer);
  if (!record?.port) throw new Error('App is closed');
  return record;
}

export class LinkRevoked extends Error {}

export function client(records: Registry, id: string) {
  async function send(peer: string, path: string, body: unknown, key?: string, offset = 0) {
    const { port, instance } = endpoint(records, peer);
    const headers = { 'content-type': 'application/json', 'x-app-id': id, 'x-app-instance': instance,
      ...(offset ? { range: "bytes=" + offset + "-" } : {}),
      ...(key ? { authorization: 'Bearer ' + key } : {}) };
    return new Promise<IncomingMessage>((resolve, reject) => {
      const req = request({ host, port, path, headers, method: 'POST', agent: false }, resolve);
      req.on('error', () => reject(new Error('App is closed')));
      req.end(JSON.stringify(body));
    });
  }

  async function post(peer: string, path: string, body: unknown, key?: string) {
    const response = await send(peer, path, body, key);
    if (response.statusCode !== 200) {
      response.resume();
      if (response.statusCode === 401) throw new LinkRevoked('App link denied');
      throw new Error('App link denied');
    }
    try { return await json(response); }
    catch { throw new Error('Invalid app response'); }
  }
  return { post, send };
}

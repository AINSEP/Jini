import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Socket } from 'node:net';
import { once } from 'node:events';
import { createServer, IncomingMessage, request, ServerResponse } from 'node:http';
import express from 'express';
import { expect, it, vi } from 'vitest';
import {
  createLocalAccessMiddleware, createLocalAccessSecretStore, createLocalAccessUpgradeGuard, createNodeLocalAccess,
  type LocalAccessMode,
} from '../local-access.js';

async function fixture(rawNode = false, localAgentsEnabled = false) {
  const app = express();
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
  const origin = 'http://127.0.0.1:' + address.port;
  let mode: LocalAccessMode = 'open';
  const modes = {
    get: () => mode,
    set: async (change: { mode: LocalAccessMode }) => mode = change.mode,
    subscribe: () => () => {},
  };
  const options = { origin, modes, localAgentsEnabled, secret: createLocalAccessSecretStore() };
  const accepted = vi.fn();
  const isUpload = (req: IncomingMessage) => req.url === '/upload';
  const upgradeHandler: Parameters<typeof createNodeLocalAccess>[0]['upgrade'] = (_req, socket, head) => {
    accepted(head);
    socket.end('HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n');
  };
  if (rawNode) {
    const guarded = createNodeLocalAccess({
      ...options, isUpload, request: (_req, res) => res.writeHead(204).end(), upgrade: upgradeHandler,
    });
    server.on('request', guarded.request);
    server.on('upgrade', guarded.upgrade);
  } else {
    app.use(createLocalAccessMiddleware({ ...options, isUpload }));
    app.use((_req, res) => res.sendStatus(204));
    server.on('request', app);
    server.on('upgrade', createLocalAccessUpgradeGuard({ ...options, accept: upgradeHandler }));
  }
  return { ...options, accepted, server };
}

async function upgrade({ origin, from }: { origin: string; from: string }) {
  const req = request(origin, { agent: false, headers: { Connection: 'Upgrade', Upgrade: 'websocket', Origin: from } });
  req.end();
  const [response] = await once(req, 'response');
  response.resume();
  return response.statusCode;
}

it.each([false, true])('guards upgrades and preflights across live mode changes (raw Node: %s)', async rawNode => {
  const { server, accepted, origin, modes, secret } = await fixture(rawNode);
  const from = 'https://foreign.example';
  try {
    expect(await upgrade({ origin, from: origin })).toBe(204);
    expect(accepted).toHaveBeenCalledOnce();
    expect((await fetch(origin + '/upload', { method: 'POST' })).status).toBe(204);
    expect((await fetch(origin, { method: 'POST' })).status).toBe(415);
    for (const mode of ['open', 'locked'] as const) {
      await modes.set({ mode });
      expect(await upgrade({ origin, from })).toBe(403);
      const response = await fetch(origin, { method: 'OPTIONS', headers: {
        Origin: from, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Private-Network': 'true',
      } });
      expect(response.status).toBe(403);
      expect(response.headers.has('Access-Control-Allow-Origin')).toBe(false);
      expect(response.headers.has('Access-Control-Allow-Private-Network')).toBe(false);
      expect(await response.json()).toMatchObject({ code: 'ORIGIN_MISMATCH' });
    }
    expect(await upgrade({ origin, from: origin })).toBe(401);
    expect(accepted).toHaveBeenCalledOnce();
    expect((await fetch(origin)).status).toBe(401);
    expect((await fetch(origin, { headers: { Authorization: 'Bearer ' + secret.token() } })).status).toBe(204);
  } finally {
    server.close();
  }
});

it('rejects a Node request without a method and removes existing CORS grants', () => {
  const req = new IncomingMessage(new Socket());
  const res = new ServerResponse(req);
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  const next = vi.fn();
  createLocalAccessMiddleware({
    origin: 'http://localhost', secret: createLocalAccessSecretStore(),
    modes: { get: () => 'open', set: async change => change.mode, subscribe: () => () => {} },
  })(req, res, next);
  expect(next).not.toHaveBeenCalled();
  expect(res.statusCode).toBe(400);
  expect(res.hasHeader('Access-Control-Allow-Origin')).toBe(false);
  expect(res.hasHeader('Access-Control-Allow-Private-Network')).toBe(false);
});

it('keeps duplicate Host headers visible through the raw Node adapter', async () => {
  const { server, origin } = await fixture(true);
  try {
    const req = request(origin, { headers: ['Host', new URL(origin).host, 'Host', new URL(origin).host] });
    req.end();
    const [response] = await once(req, 'response');
    const [data] = await once(response, 'data');
    expect(response.statusCode).toBe(400);
    expect(JSON.parse(String(data))).toMatchObject({ code: 'HOST_DUPLICATE' });
  } finally {
    server.close();
  }
});

it('admits the trusted owner but refuses a local child even in compatibility mode', async () => {
  const { server, origin, secret } = await fixture(true, true);
  try {
    // Keep the owner credential in the host closure and hand the agent only its scoped environment.
    const { stdout } = await promisify(execFile)(process.execPath, [
      '-e',
      'fetch(process.argv[1]).then(response => process.stdout.write(JSON.stringify({ status: response.status, env: process.env })))',
      origin,
    ], { env: { PATH: '/scoped/bin' }, encoding: 'utf8' });
    expect(JSON.parse(stdout)).toEqual({ status: 401, env: { PATH: '/scoped/bin' } });
    expect(stdout).not.toContain(secret.token());
    expect((await fetch(origin, { headers: { Authorization: 'Bearer ' + secret.token() } })).status).toBe(204);
    expect(await upgrade({ origin, from: origin })).toBe(401);
  } finally {
    server.close();
  }
});

it('selects distinct credentials and refusal statuses per route over Node HTTP', async () => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP listener');
    const origin = 'http://127.0.0.1:' + address.port;
    const secret = createLocalAccessSecretStore({ separateShellToken: true });
    const middleware = createLocalAccessMiddleware({
      origin, secret, modes: { get: () => 'locked', set: async change => change.mode, subscribe: () => () => {} },
      credentialForRequest: req => req.url === '/mcp' ? 'mcp-bearer' : 'shell-cookie',
      refusalStatuses: { SECRET_MISSING: 403 },
    });
    server.on('request', (req, res) => middleware(req, res, () => res.writeHead(204).end()));
    const cookie = { Cookie: secret.cookie({ origin }).split(';')[0]! };
    const bearer = { Authorization: 'Bearer ' + secret.token() };
    expect((await fetch(origin, { headers: cookie })).status).toBe(204);
    expect((await fetch(origin + '/mcp', { headers: bearer })).status).toBe(204);
    const absent = await fetch(origin);
    expect(absent.status).toBe(403);
    expect(await absent.json()).toMatchObject({ code: 'SECRET_MISSING', status: 403 });
    const wrong = await fetch(origin + '/mcp', { headers: cookie });
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toMatchObject({ code: 'SECRET_INVALID', status: 401 });
  } finally {
    server.close();
  }
});

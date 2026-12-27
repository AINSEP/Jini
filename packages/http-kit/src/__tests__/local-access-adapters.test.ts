import { PassThrough } from 'node:stream';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Socket } from 'node:net';
import { once } from 'node:events';
import { createServer, IncomingMessage, request, ServerResponse } from 'node:http';
import express from 'express';
import { expect, it, vi } from 'vitest';
import {
  createLocalAccessMiddleware, createLocalAccessSecretStore, createLocalAccessUpgradeGuard, createNodeLocalAccess,
  type LocalAccessMode, type LocalAccessOptions,
} from '../local-access.js';

type FixtureSettings = {
  policy?: Pick<LocalAccessOptions, 'admitOpaqueAsset' | 'allowUnauthenticatedPages' | 'launcherCredential' |
    'jsonBodyPolicy' | 'onLauncherRequest' | 'credentialForRequest' | 'isUpload'>;
  shellCookiePath?: string;
};

async function fixture(rawNode = false, localAgentsEnabled = false, settings: FixtureSettings = {}) {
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
  const secret = createLocalAccessSecretStore(settings);
  const options = { origin, modes, localAgentsEnabled, secret, ...settings.policy };
  const accepted = vi.fn();
  const seen = vi.fn<(request: IncomingMessage) => void>();
  const isUpload = (req: IncomingMessage) => req.url === '/upload';
  const upgradeHandler: Parameters<typeof createNodeLocalAccess>[0]['upgrade'] = (req, socket, head) => {
    accepted(head);
    seen(req);
    const key = req.headers['sec-websocket-key'];
    if (typeof key === 'string') {
      // The WebSocket handshake requires this digest for the protocol response field.
      const digest = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      socket.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n' +
        'Sec-WebSocket-Accept: ' + digest + '\r\n\r\n');
      return;
    }
    socket.end('HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n');
  };
  if (rawNode) {
    const guarded = createNodeLocalAccess({
      isUpload, ...options, request: (req, res) => {
        seen(req);
        res.writeHead(204).end();
      }, upgrade: upgradeHandler,
    });
    server.on('request', guarded.request);
    server.on('upgrade', guarded.upgrade);
  } else {
    app.use(createLocalAccessMiddleware({ isUpload, ...options }));
    app.use((req, res) => {
      seen(req);
      res.sendStatus(204);
    });
    server.on('request', app);
    server.on('upgrade', createLocalAccessUpgradeGuard({ ...options, accept: upgradeHandler }));
  }
  return { ...options, accepted, seen, server };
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

it('survives a client reset on a refused upgrade socket', () => {
  const socket = new PassThrough();
  const accept = vi.fn();
  createLocalAccessUpgradeGuard({
    origin: 'http://localhost', secret: createLocalAccessSecretStore(),
    modes: { get: () => 'open', set: async change => change.mode, subscribe: () => () => {} }, accept,
  })(new IncomingMessage(new Socket()), socket, Buffer.alloc(0));
  expect(() => socket.emit('error', new Error('read ECONNRESET'))).not.toThrow();
  expect(socket.destroyed).toBe(true);
  expect(accept).not.toHaveBeenCalled();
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

type Probe = {
  path: string;
  headers?: Record<string, string>;
  websocket?: boolean;
  method?: string;
  body?: string;
};

function probe(origin: string, { path, headers, websocket, method, body }: Probe) {
  const handshake = {
    Connection: 'Upgrade', Upgrade: 'websocket',
    'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
  };
  return new Promise<number | undefined>((resolve, reject) => {
    const req = request(origin + path, {
      agent: false, method: method ?? 'GET', headers: { ...headers, ...(websocket && handshake) },
    });
    req.once('error', reject);
    req.once('response', res => {
      res.resume();
      resolve(res.statusCode);
    });
    req.once('upgrade', (res, socket) => {
      socket.destroy();
      if (res.headers['sec-websocket-accept'] !== 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=') {
        reject(new Error('Invalid WebSocket handshake'));
        return;
      }
      resolve(res.statusCode);
    });
    req.end(body);
  });
}

type AdmissionOption = 'admitOpaqueAsset' | 'allowUnauthenticatedPages' | 'launcherCredential' | 'jsonBodyPolicy';
type AdmissionCase = [
  name: string, probe: Probe, baseline: number,
  whenEnabled?: [option: AdmissionOption, status: number, blockedBy?: AdmissionOption],
];

function admissionCases(origin: string, bearer: string): AdmissionCase[] {
  const crossSite = { 'Sec-Fetch-Site': 'cross-site' };
  const navigation = { ...crossSite, 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
  const frame = { ...navigation, 'Sec-Fetch-Dest': 'iframe' };
  const script = { ...crossSite, 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'script' };
  const opaque = { ...script, Origin: 'null' };
  const launcher = { 'X-Launch-Key': 'key' };
  const authorized = { Authorization: 'Bearer ' + bearer };
  const chunked = { ...authorized, 'Transfer-Encoding': 'chunked' };
  const asset = '/frame/key/module.js?v=1';
  return [
    ['same-origin page', { path: '/page', headers: { Origin: origin } }, 401, ['allowUnauthenticatedPages', 204]],
    ['same-site subresource', { path: '/page', headers: { ...script, 'Sec-Fetch-Site': 'same-site' } }, 403],
    ['cross-origin page', { path: '/page', headers: { ...navigation, Origin: 'https://foreign.example' } }, 403],
    ['opaque asset', { path: asset, headers: opaque }, 403, ['admitOpaqueAsset', 204]],
    ['opaque frame', { path: asset, headers: { ...frame, Origin: 'null' } }, 403],
    ['external document', { path: '/page', headers: navigation }, 403, ['allowUnauthenticatedPages', 204]],
    ['external document with Origin', { path: '/page', headers: { ...navigation, Origin: origin } }, 403],
    ['external frame', { path: '/page', headers: frame }, 403],
    ['external script', { path: '/page', headers: script }, 403],
    ['external API document', { path: '/api', headers: navigation }, 403],
    ['same-origin upgrade', { path: '/page', headers: { Origin: origin }, websocket: true }, 401],
    ['external upgrade', { path: '/page', headers: navigation, websocket: true }, 403],
    ['opaque upgrade', { path: asset, headers: opaque, websocket: true }, 403],
    ['launcher request', { path: '/api', headers: launcher }, 401, ['launcherCredential', 204]],
    ['launcher upgrade', { path: '/api', headers: launcher, websocket: true }, 401, ['launcherCredential', 101]],
    ['foreign launcher', { path: '/api', headers: { ...launcher, ...crossSite } }, 403],
    ['external navigation with launcher header', { path: '/page', headers: { ...navigation, ...launcher } },
      403, ['allowUnauthenticatedPages', 204, 'launcherCredential']],
    ['bodyless write', { path: '/api', method: 'POST', headers: authorized }, 415, ['jsonBodyPolicy', 204]],
    ['chunked write', { path: '/api', method: 'POST', headers: chunked, body: 'x' }, 415],
    ['chunked exemption', { path: '/api/text?q=1', method: 'POST', headers: chunked, body: 'x' },
      415, ['jsonBodyPolicy', 204]],
  ];
}

function expectedStatus(row: AdmissionCase, policy: NonNullable<FixtureSettings['policy']>) {
  const [, , baseline, whenEnabled] = row;
  if (!whenEnabled) return baseline;
  const [option, status, blockedBy] = whenEnabled;
  return policy[option] && !(blockedBy && policy[blockedBy]) ? status : baseline;
}

function expectRewrittenPath(req: IncomingMessage, rawNode: boolean) {
  expect(req.url).toBe('/assets/module.js?v=1');
  if (!rawNode) expect(req).toHaveProperty('originalUrl', '/assets/module.js?v=1');
}

function launcherHeaders(req: IncomingMessage) {
  return {
    header: req.headers['x-launch-key'],
    distinct: req.headersDistinct['x-launch-key'],
    raw: req.rawHeaders.some((name, index) => index % 2 === 0 && name.toLowerCase() === 'x-launch-key'),
  };
}

it.each(['Express', 'Node HTTP'])('checks local access options off and on through %s', async host => {
  const launcher = vi.fn(launcherHeaders);
  const opaqueAsset: NonNullable<LocalAccessOptions['admitOpaqueAsset']> = ({ path, fetchDest, fetchMode }) =>
    path === '/frame/key/module.js' && fetchDest === 'script' && fetchMode === 'cors'
      ? '/assets/module.js' : false;
  const policies = {
    off: {}, cookie: {},
    opaque: { admitOpaqueAsset: opaqueAsset },
    pages: { allowUnauthenticatedPages: true },
    launcher: { launcherCredential: { header: 'X-Launch-Key', token: 'key' }, onLauncherRequest: launcher },
    json: { jsonBodyPolicy: { exemptPaths: ['/api/text'] } },
  };
  const variants: Record<string, NonNullable<FixtureSettings['policy']>> = {
    ...policies,
    all: { ...policies.opaque, ...policies.pages, ...policies.launcher, ...policies.json },
  };
  const rawNode = host === 'Node HTTP';
  for (const [variant, policy] of Object.entries(variants)) {
    const cookiePath = variant === 'all' || variant === 'cookie' ? '/shell' : '/';
    const { server, origin, modes, seen, secret } = await fixture(rawNode, false, { policy, shellCookiePath: cookiePath });
    try {
      await modes.set({ mode: 'locked' });
      for (const row of admissionCases(origin, secret.token())) {
        const [name, input] = row;
        seen.mockClear();
        launcher.mockClear();
        const expected = expectedStatus(row, policy);
        expect(await probe(origin, input), variant + ' / ' + name).toBe(expected);
        const admitted = expected < 400;
        expect(seen).toHaveBeenCalledTimes(Number(admitted));
        if (name === 'opaque asset' && admitted) expectRewrittenPath(seen.mock.calls[0]![0], rawNode);
        if (admitted && row[3]?.[0] === 'launcherCredential') {
          const [req] = seen.mock.calls[0]!;
          expect(launcher).toHaveBeenCalledExactlyOnceWith(req);
          const removed = { header: undefined, distinct: undefined, raw: false };
          expect(launcher.mock.results[0]?.value).toEqual(removed);
          expect(launcherHeaders(req)).toEqual(removed);
        } else {
          expect(launcher).not.toHaveBeenCalled();
        }
      }
      expect(secret.cookie({ origin })).toContain('; Path=' + cookiePath + ';');
      expect(secret.clearCookie({ origin })).toContain('; Path=' + cookiePath + ';');
    } finally {
      await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    }
  }
});

it.each([false, true])('does not admit a launcher header on a bearer route (raw Node: %s)', async rawNode => {
  const onLauncherRequest = vi.fn();
  const { server, origin, modes, seen, secret } = await fixture(rawNode, false, { policy: {
    launcherCredential: { header: 'X-Launch-Key', token: 'key' }, onLauncherRequest,
    credentialForRequest: req => req.url === '/mcp' ? 'mcp-bearer' : undefined,
  } });
  try {
    await modes.set({ mode: 'locked' });
    const launcher = { 'X-Launch-Key': 'key' };
    expect(await probe(origin, { path: '/mcp', headers: launcher })).toBe(401);
    expect(await probe(origin, { path: '/mcp', headers: launcher, websocket: true })).toBe(401);
    expect(seen).not.toHaveBeenCalled();
    const both = { ...launcher, Authorization: 'Bearer ' + secret.token() };
    expect(await probe(origin, { path: '/mcp', headers: both })).toBe(204);
    expect(launcherHeaders(seen.mock.calls[0]![0])).toEqual({ header: undefined, distinct: undefined, raw: false });
    expect(onLauncherRequest).not.toHaveBeenCalled();
    expect(await probe(origin, { path: '/other', headers: launcher })).toBe(204);
    expect(onLauncherRequest).toHaveBeenCalledOnce();
  } finally {
    server.close();
  }
});

it.each([false, true])('refuses with 500 when a host access callback throws (raw Node: %s)', async rawNode => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const fail = () => { throw new URIError('private detail'); };
  const { server, origin, seen } = await fixture(rawNode, false, { policy: {
    admitOpaqueAsset: fail,
    credentialForRequest: req => req.url === '/route' ? fail() : undefined,
  } });
  try {
    expect(await probe(origin, { path: '/asset', headers: { Origin: 'null' } })).toBe(500);
    expect(await probe(origin, { path: '/route', websocket: true })).toBe(500);
    const response = await fetch(origin + '/route');
    expect(response.status).toBe(500);
    const body = await response.text();
    expect(JSON.parse(body)).toEqual({ ok: false, status: 500, code: 'CALLBACK_FAILED', message: expect.any(String) });
    expect(body).not.toContain('private detail');
    expect(seen).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(log.mock.calls)).not.toContain('private detail');
  } finally {
    log.mockRestore();
    server.close();
  }
});

it.each([false, true])('refuses with 500 when isUpload throws (raw Node: %s)', async rawNode => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { server, origin, seen } = await fixture(rawNode, false, { policy: {
    isUpload: () => { throw new URIError('private detail'); },
  } });
  try {
    const response = await fetch(origin + '/upload', { method: 'POST' });
    expect(response.status).toBe(500);
    const body = await response.text();
    expect(JSON.parse(body)).toEqual({ ok: false, status: 500, code: 'CALLBACK_FAILED', message: expect.any(String) });
    expect(body).not.toContain('private detail');
    expect(seen).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('(isUpload)'), expect.anything());
    expect(JSON.stringify(log.mock.calls)).not.toContain('private detail');
  } finally {
    log.mockRestore();
    server.close();
  }
});

it.each([false, true])('continues the request when onLauncherRequest throws (raw Node: %s)', async rawNode => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { server, origin, modes, seen } = await fixture(rawNode, false, { policy: {
    launcherCredential: { header: 'X-Launch-Key', token: 'key' },
    onLauncherRequest: () => { throw new URIError('private detail'); },
  } });
  try {
    await modes.set({ mode: 'locked' });
    const headers = { 'X-Launch-Key': 'key' };
    expect(await probe(origin, { path: '/run', headers })).toBe(204);
    expect(await probe(origin, { path: '/run', headers, websocket: true })).toBe(101);
    expect(seen).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('(onLauncherRequest)'), expect.anything());
    expect(JSON.stringify(log.mock.calls)).not.toContain('private detail');
  } finally {
    log.mockRestore();
    server.close();
  }
});

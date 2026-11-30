/**
 * @file The Node adapter against the `Server` contract, over a real socket. These cases moved here
 * from core when the contract became types only: matching and dispatch are the adapter's code.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import type { Server, ServerRoute } from '@jini-ai/core/contracts/server';
import { createNodeServer, matchServerPath, type NodeServer } from './node-server.ts';

/** Route code in the shape packages use: it takes `{ app }`, never a concrete server. */
function registerNoteRoutes({ app }: { readonly app: Server }): void {
  app.route({
    method: 'GET',
    path: '/notes/:id',
    handler: ({ request, params }) =>
      Response.json({ id: params.id, view: new URL(request.url).searchParams.get('view') }),
  });
  app.route({
    method: 'POST',
    path: '/notes',
    handler: async ({ request }) => Response.json({ created: await request.json() }, { status: 201 }),
  });
  app.route({
    method: 'GET',
    path: '/whoami',
    handler: ({ client }) => Response.json({ address: client?.address ?? null }),
  });
  app.route({
    method: 'GET',
    path: '/cookies',
    handler: () => {
      const headers = new Headers();
      headers.append('set-cookie', 'a=1; Path=/; HttpOnly');
      headers.append('set-cookie', 'b=2; Expires=Wed, 21 Oct 2026 07:28:00 GMT');
      return new Response('ok', { headers });
    },
  });
  app.route({
    method: 'OPTIONS',
    path: '/notes',
    handler: () => new Response(null, { status: 204, headers: { 'access-control-allow-methods': 'POST' } }),
  });
}

/** Host-side mount: a package hands back its routes as data and the host registers each one. */
function mount({ app, routes }: { readonly app: Server; readonly routes: readonly ServerRoute[] }): void {
  for (const route of routes) app.route(route);
}

describe('node-server adapter', () => {
  let app: NodeServer;
  let base = '';
  before(async () => {
    app = createNodeServer();
    registerNoteRoutes({ app });
    base = `http://127.0.0.1:${(await app.listen({ port: 0 })).port}`;
  });
  after(() => app.close());

  it('dispatches a Request to the matching handler with decoded path params', async () => {
    const response = await fetch(`${base}/notes/a%20b?view=full`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { id: 'a b', view: 'full' });
  });

  it('lets an async handler read the request body', async () => {
    const response = await fetch(`${base}/notes`, { method: 'POST', body: JSON.stringify({ title: 'hi' }) });
    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), { created: { title: 'hi' } });
  });

  it('answers unmatched paths with 404 and unmatched methods with 405', async () => {
    assert.equal((await fetch(`${base}/missing`)).status, 404);
    const wrongMethod = await fetch(`${base}/notes/1`, { method: 'DELETE' });
    assert.equal(wrongMethod.status, 405);
    assert.equal(wrongMethod.headers.get('allow'), 'GET, HEAD');
  });

  it('answers HEAD from the GET route with its status and headers but no body', async () => {
    const response = await fetch(`${base}/notes/7`, { method: 'HEAD' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/json');
    assert.equal(await response.text(), '');
  });

  it('routes OPTIONS like any other method, so a preflight can be answered', async () => {
    const response = await fetch(`${base}/notes`, { method: 'OPTIONS' });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('access-control-allow-methods'), 'POST');
  });

  it('passes the socket peer address as client.address, ignoring forwarded headers', async () => {
    const response = await fetch(`${base}/whoami`, { headers: { 'x-forwarded-for': '203.0.113.9' } });
    assert.deepEqual(await response.json(), { address: '127.0.0.1' });
  });

  it('sends each Set-Cookie as its own header, not one comma-joined value', async () => {
    const response = await fetch(`${base}/cookies`);
    assert.deepEqual(response.headers.getSetCookie(), ['a=1; Path=/; HttpOnly', 'b=2; Expires=Wed, 21 Oct 2026 07:28:00 GMT']);
  });

  it('serves a route list mounted as ServerRoute data', async () => {
    mount({ app, routes: [{ method: 'GET', path: '/mounted', handler: () => new Response('mounted') }] });
    assert.equal(await (await fetch(`${base}/mounted`)).text(), 'mounted');
  });

  it('rejects a second registration of the same method and path', () => {
    assert.throws(() => app.route({ method: 'POST', path: '/notes', handler: () => new Response(null) }), {
      message: 'The route POST /notes is registered twice. Remove one of the two registrations.',
    });
  });
});

describe('node-server route precedence', () => {
  let app: NodeServer;
  let base = '';
  before(async () => {
    app = createNodeServer();
    const reply = (text: string) => () => new Response(text);
    // Param routes registered first, so registration order cannot be what picks the literal.
    app.route({ method: 'GET', path: '/x/:id', handler: reply('param') });
    app.route({ method: 'GET', path: '/x/new', handler: reply('literal') });
    app.route({ method: 'GET', path: '/a/:p/c', handler: reply('param-first') });
    app.route({ method: 'GET', path: '/a/b/:q', handler: reply('literal-first') });
    base = `http://127.0.0.1:${(await app.listen({ port: 0 })).port}`;
  });
  after(() => app.close());

  it('prefers a literal segment over a :param at the same position, whatever the registration order', async () => {
    assert.equal(await (await fetch(`${base}/x/new`)).text(), 'literal');
    assert.equal(await (await fetch(`${base}/x/42`)).text(), 'param');
  });

  it('decides at the first segment where the paths differ', async () => {
    assert.equal(await (await fetch(`${base}/a/b/c`)).text(), 'literal-first');
    assert.equal(await (await fetch(`${base}/a/z/c`)).text(), 'param-first');
  });

  it('treats paths that differ only in param names as the same path', () => {
    assert.throws(() => app.route({ method: 'GET', path: '/x/:slug', handler: () => new Response(null) }), {
      message: 'The route GET /x/:slug is registered twice. Remove one of the two registrations.',
    });
  });
});

describe('Notes consumption of the shared dispatcher', () => {
  let app: NodeServer;
  let base = '';
  before(async () => {
    app = createNodeServer();
    app.route({ method: 'GET', path: '/locals', handler: ({ locals }) => {
      if (!locals) return new Response('no request locals', { status: 500 });
      const previous = locals.visited ?? null;
      locals.visited = true;
      return Response.json({ previous });
    } });
    base = `http://127.0.0.1:${(await app.listen({ port: 0 })).port}`;
  });
  after(() => app.close());

  it('gives handlers fresh request locals without retaining a previous request', async () => {
    for (let index = 0; index < 2; index += 1) {
      const response = await fetch(`${base}/locals`);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { previous: null });
    }
  });

  it('does not normalize dot segments into a registered route', async () => {
    const result = await new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      const request = httpRequest(`${base}/`, { path: '/other/../locals' }, (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => { body += chunk; });
        response.on('end', () => resolve({ status: response.statusCode, body }));
      });
      request.on('error', reject);
      request.end();
    });
    assert.deepEqual(result, { status: 404, body: 'Not Found' });
  });
});

describe('matchServerPath', () => {
  it('returns params for :name segments and an empty object for a literal match', () => {
    assert.deepEqual(matchServerPath({ pattern: '/a/:x/b/:y', pathname: '/a/1/b/two' }), { x: '1', y: 'two' });
    assert.deepEqual(matchServerPath({ pattern: '/health', pathname: '/health' }), {});
  });

  it('rejects differing literals, segment counts, trailing slashes and empty params', () => {
    assert.equal(matchServerPath({ pattern: '/notes/:id', pathname: '/posts/1' }), null);
    assert.equal(matchServerPath({ pattern: '/notes/:id', pathname: '/notes/1/extra' }), null);
    assert.equal(matchServerPath({ pattern: '/notes', pathname: '/notes/' }), null);
    assert.equal(matchServerPath({ pattern: '/notes/:id', pathname: '/notes/' }), null);
  });

  it('does not match a param whose percent-encoding is malformed', () => {
    assert.equal(matchServerPath({ pattern: '/notes/:id', pathname: '/notes/%E0%A4%A' }), null);
  });

  it('takes named required args, not positional ones', () => {
    // @ts-expect-error Pattern and pathname are named required args.
    assert.throws(() => matchServerPath('/notes/:id', '/notes/1'));
  });
});

describe('node-server onUnmatched hook', () => {
  const calls: string[] = [];
  const reported: unknown[] = [];
  let app: NodeServer;
  let base = '';
  let hook: (required: { request: Request }) => Response | undefined | Promise<Response | undefined> = () => undefined;

  before(async () => {
    app = createNodeServer({}, {
      onUnmatched: (required) => { calls.push(`${required.request.method} ${new URL(required.request.url).pathname}`); return hook(required); },
      reportError: ({ error }) => { reported.push(error); },
    });
    app.route({ method: 'GET', path: '/known', handler: () => new Response('known') });
    base = `http://127.0.0.1:${(await app.listen({ port: 0 })).port}`;
  });
  after(() => app.close());

  it('answers today\'s plain 404 when the hook returns undefined', async () => {
    hook = () => undefined;
    const response = await fetch(`${base}/nothing`);
    assert.equal(response.status, 404);
    assert.equal(await response.text(), 'Not Found');
    assert.deepEqual(calls.splice(0), ['GET /nothing']);
  });

  it('answers with the hook\'s Response, awaited when async', async () => {
    hook = async () => new Response('from hook', { status: 200, headers: { 'content-type': 'text/plain' } });
    const response = await fetch(`${base}/anything`);
    assert.equal(response.status, 200);
    assert.equal(await response.text(), 'from hook');
    calls.splice(0);
  });

  it('never calls the hook for a matched route, or for a matched path with another method (405 stays)', async () => {
    hook = () => new Response('hook must not answer', { status: 200 });
    assert.equal(await (await fetch(`${base}/known`)).text(), 'known');
    const wrong = await fetch(`${base}/known`, { method: 'POST' });
    assert.equal(wrong.status, 405);
    assert.equal(wrong.headers.get('allow'), 'GET, HEAD');
    assert.deepEqual(calls, []);
  });

  it('answers 500 in plain words and reports the error when the hook throws', async () => {
    const failure = new Error('hook exploded');
    hook = () => { throw failure; };
    const response = await fetch(`${base}/boom`);
    assert.equal(response.status, 500);
    assert.match(await response.text(), /^The server could not finish this request\. Reference: [0-9a-f]{12}\. Try again; if it keeps failing, send this reference to the site's owner\.$/);
    assert.deepEqual(reported.splice(0), [failure]);
    calls.splice(0);
  });

  it('without a hook an unmatched request is the same 404', async () => {
    const plainApp = createNodeServer();
    const port = (await plainApp.listen({ port: 0 })).port;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/nothing`);
      assert.equal(response.status, 404);
      assert.equal(await response.text(), 'Not Found');
    } finally {
      await plainApp.close();
    }
  });
});

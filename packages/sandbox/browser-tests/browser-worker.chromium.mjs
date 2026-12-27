// Run against the built entry in Chromium, using the repository's existing DevTools driver.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { launchChromium } from '../../../scripts/browser-tests/canvas-runtime.mjs';

async function fixture(t) {
  const module = await readFile(new URL('../dist/browser-worker/index.js', import.meta.url));
  const hits = [];
  const server = createServer((request, response) => {
    if (request.url === '/worker.js') {
      response.setHeader('Content-Type', 'text/javascript');
      return response.end(module);
    }
    if (request.url === '/probe') hits.push(request.method);
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.setHeader('Content-Type', 'text/html');
    response.end('<!doctype html><body>host</body>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const origin = 'http://127.0.0.1:' + server.address().port;
  const page = await launchChromium(t);
  await page.open(origin);
  await page.waitFor("document.body?.textContent === 'host'");
  await page.eval(`(async () => {
    const { startBrowserFetchWorker } = await import('/worker.js');
    window.start = (source, requestMs = 3000) => startBrowserFetchWorker({
      document, source, title: '</script><script>throw Error()</script>', bootMs: 5000, requestMs
    });
    window.call = (worker, path, signal) => worker.request({ path, method: 'GET', contentType: 'text/plain', body: '' }, { signal });
  })()`);
  return { page, origin, hits };
}

const isolation = `
  var app = { default: { async fetch(request) {
    const openStorage = () => new Promise((resolve, reject) => {
      const attempt = indexedDB.open('private');
      attempt.onsuccess = resolve;
      attempt.onerror = reject;
    });
    const denied = async fn => { try { await fn(); return false; } catch { return true; } };
    const url = URL.createObjectURL(new Blob(['export default 42'], { type: 'text/javascript' }));
    const result = {
      storage: await denied(openStorage),
      local: await denied(() => localStorage.length),
      parent: await denied(() => parent.document.body),
      network: await denied(() => fetch('ORIGIN/probe')),
      dynamic: await denied(() => import(url)),
      nested: await denied(() => new Worker(url)),
      shared: await denied(() => new SharedWorker(url)),
      scripts: await denied(() => importScripts(url)),
      credentials: request.credentials, headers: [...request.headers], url: request.url
    };
    URL.revokeObjectURL(url);
    return Response.json(result);
  } } };
`;

test('opaque worker cannot reach storage, parent DOM, network or more code', { timeout: 30000 }, async t => {
  const { page, origin, hits } = await fixture(t);
  const source = isolation.replace('ORIGIN', origin);
  const result = await page.eval(`(async () => {
    const worker = await start(${JSON.stringify(source)});
    const response = await call(worker, '/safe?q=1');
    worker.dispose();
    return response;
  })()`);
  assert.equal(result.status, 200);
  assert.equal(result.contentType, 'application/json');
  assert.deepEqual(JSON.parse(result.body), {
    storage: true, local: true, parent: true, network: true, dynamic: true, nested: true,
    shared: true, scripts: true, credentials: 'omit', headers: [['content-type', 'text/plain']], url: 'https://app.invalid/safe?q=1',
  });
  assert.deepEqual(hits, []);
});

const echo = `
  self.postMessage('ready');
  self.postMessage({ status: 200, body: 'forged', contentType: 'text/plain' });
  var app = { default: { async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/slow') await new Promise(done => setTimeout(done, 80));
    return new Response(path);
  } } };
`;

test('forged global messages cannot take over concurrent private replies or revive an aborted call', { timeout: 30000 }, async t => {
  const { page } = await fixture(t);
  const result = await page.eval(`(async () => {
    const worker = await start(${JSON.stringify(echo)});
    const controller = new AbortController();
    const aborted = call(worker, '/slow', controller.signal).catch(error => error.name);
    const slow = call(worker, '/slow');
    controller.abort();
    window.postMessage({ status: 200, body: 'forged' }, '*');
    document.querySelector('iframe').contentWindow.postMessage('replace', '*', [new MessageChannel().port2]);
    const fast = await call(worker, '/fast');
    const slowResult = await slow;
    const final = await call(worker, '/last');
    worker.dispose();
    return [await aborted, fast.body, slowResult.body, final.body];
  })()`);
  assert.deepEqual(result, ['AbortError', '/fast', '/slow', '/last']);
});

test('worker responses preserve a BOM and split UTF-8 at the exact byte limit', { timeout: 30000 }, async t => {
  const { page } = await fixture(t);
  const source = `
    var app = { default: { fetch() {
      const bytes = new TextEncoder().encode('\\uFEFF' + 'a'.repeat(65531) + 'é');
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(bytes.subarray(0, 1));
          controller.enqueue(bytes.subarray(1, -1));
          controller.enqueue(bytes.subarray(-1));
          controller.close();
        }
      }), { headers: { 'content-type': 'text/plain' } });
    } } };
  `;
  const reply = await page.eval(`(async () => {
    const worker = await start(${JSON.stringify(source)});
    try { return await call(worker, '/text'); }
    finally { worker.dispose(); }
  })()`);
  assert.deepEqual(reply, { status: 200, contentType: 'text/plain', body: '\uFEFF' + 'a'.repeat(65531) + 'é' });
});

test('stream overflow, invalid responses, worker faults and hangs tear down all calls', { timeout: 30000 }, async t => {
  const { page } = await fixture(t);
  for (const behavior of [
    "return new Response(new ReadableStream({start(c){ c.enqueue(new Uint8Array(65536)); c.enqueue(Uint8Array.of(65)); }}),{headers:{'content-type':'text/plain'}})",
    "return new Response(Uint8Array.of(255), {headers:{'content-type':'text/plain'}})",
    "return new Response('unsafe', {headers:{'content-type':'text/html'}})",
    "setTimeout(() => { throw Error('private'); }); return new Promise(() => {})",
    'return new Promise(() => {})',
  ]) {
    const source = `var app = { default: { fetch(req) { if (req.url.endsWith('/other')) return new Promise(() => {}); ${behavior} } } };`;
    const result = await page.eval(`(async () => {
      const worker = await start(${JSON.stringify(source)}, 500);
      const results = await Promise.allSettled([call(worker, '/bad'), call(worker, '/other')]);
      return [results.map(r => r.reason?.message), document.querySelectorAll('iframe').length];
    })()`);
    const message = behavior.startsWith('return new Promise') ? 'Browser worker request timed out' : 'Browser worker failed';
    assert.deepEqual(result, [[message, message], 0]);
  }
});

test('repeated disposal releases the opaque frames and rejects pending calls', { timeout: 30000 }, async t => {
  const { page } = await fixture(t);
  assert.deepEqual(await page.eval(`(async () => {
    const results = [];
    for (let i = 0; i < 5; i++) {
      const worker = await start(${JSON.stringify(echo)});
      const pending = call(worker, '/slow').then(() => 'unexpected', () => 'rejected');
      worker.dispose();
      worker.dispose();
      results.push([await pending, document.querySelectorAll('iframe').length]);
    }
    return results;
  })()`), Array(5).fill(['rejected', 0]));
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHttpSession } from '../http-session.mjs';

function sessionFor(t, response) {
  t.mock.method(globalThis, 'fetch', async () => response);
  return createHttpSession({
    endpoint: 'https://example.invalid/mcp',
    credential: 'fixture',
    signal: new AbortController().signal,
  });
}

test('reads split UTF-8 and a leading BOM, then releases the stream after the matching event', async t => {
  const bytes = new TextEncoder().encode('\uFEFFdata: {"id":1,"result":"é"}\n\n');
  let canceled = false;
  const body = new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
    },
    cancel() {
      canceled = true;
      // An active peer need not finish cancellation before the tool sees its reply.
      return new Promise(() => {});
    },
  });
  const response = new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  const session = sessionFor(t, response);

  assert.equal(await session.request('tools/list'), 'é');
  assert.equal(canceled, true);
  assert.equal(body.locked, false);
});

for (const contentType of ['application/json', 'text/event-stream']) {
  test(`rejects malformed UTF-8 in ${contentType} and releases the stream`, async t => {
    const prefix = contentType === 'text/event-stream' ? 'data: ' : '';
    const bytes = Buffer.concat([Buffer.from(prefix + '{"id":1,"result":"'), Buffer.of(255), Buffer.from('"}\n\n')]);
    const response = new Response(bytes, { headers: { 'content-type': contentType } });
    const session = sessionFor(t, response);

    await assert.rejects(session.request('tools/list'), TypeError);
    assert.equal(response.body.locked, false);
  });
}

test('counts notification bytes toward the response limit before accepting a reply', async t => {
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('data: {"method":"notice"}\n\n'));
      controller.enqueue(new Uint8Array(4 * 1024 * 1024));
    },
  });
  const response = new Response(body, { headers: { 'content-type': 'text/event-stream' } });
  const session = sessionFor(t, response);

  await assert.rejects(session.request('tools/list'), /response too large/);
  assert.equal(body.locked, false);
});

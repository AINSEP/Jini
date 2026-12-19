import { once } from 'node:events';
import { get, request } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createExternalDriverClient,
  ExternalDriverError,
  startExternalDriverRun,
  type ExternalDriverRun,
  type ExternalDriverTurnInput,
} from '../external-driver.js';

const input = {
  system: 'Use the listed tools.',
  messages: [{ role: 'user', content: 'What is in the report?' }],
  tools: [{ id: 'read_report', description: 'Read a report', inputSchema: { type: 'object' } }],
} satisfies ExternalDriverTurnInput;

const runs: ExternalDriverRun[] = [];
async function start(turnTimeoutMs = 5000) {
  const run = await startExternalDriverRun({ turnTimeoutMs });
  runs.push(run);
  return run;
}

afterEach(async () => {
  await Promise.all(runs.splice(0).map(run => run.close()));
});

describe('external driver provider', () => {
  it('polls a stable request, accepts a tool reply, and carries results into the next step', async () => {
    const run = await start();
    const requests: string[] = [];
    const client = createExternalDriverClient(run, { fetchImpl: (url, init) => {
      requests.push(new URL(String(url)).pathname);
      return fetch(url, init);
    } });
    expect(new URL(run.url).hostname).toBe('127.0.0.1');
    expect(run.token).toMatch(/^[a-f0-9]{64}$/);
    expect(await client.nextTurn()).toBeNull();

    const result = run.requestTurn(input);
    const turn = await client.nextTurn();
    expect(turn).toEqual({ ...input, turnId: expect.any(String) });
    expect(await client.nextTurn()).toEqual(turn);
    const reply = { toolCalls: [{ name: 'read_report', input: { number: 1 } }] };
    await client.reply(turn!.turnId, reply);
    const { turnId } = await result;
    expect(await result).toEqual({ turnId: turn!.turnId, reply });
    expect(await client.nextTurn()).toBeNull();

    const previousToolResults = [{ turnId, callIndex: 0, name: 'read_report', content: 'Three items' }];
    const done = run.requestTurn({ ...input, previousToolResults });
    const next = await client.nextTurn();
    expect(next).toEqual({ ...input, previousToolResults, turnId: expect.any(String) });
    expect(next?.turnId).not.toBe(turnId);
    await expect(client.reply(turnId, { text: 'Stale' })).rejects.toMatchObject({ code: 'turn-not-found' });
    await client.reply(next!.turnId, { text: ' Three items. ' });
    await expect(done).resolves.toEqual({ turnId: next!.turnId, reply: { text: ' Three items. ' } });
    expect(requests).toEqual([
      '/turns/next', '/turns/next', '/turns/next', `/turns/${turnId}/reply`, '/turns/next',
      '/turns/next', `/turns/${turnId}/reply`, `/turns/${next!.turnId}/reply`,
    ]);
  });

  it('refuses missing and cross-run credentials before reading or accepting turns', async () => {
    const run = await start();
    const other = await start();
    expect(other.token).not.toBe(run.token);
    const good = createExternalDriverClient(run);
    const wrong = createExternalDriverClient({ url: run.url, token: other.token });
    const result = run.requestTurn(input);
    const { turnId } = (await good.nextTurn())!;

    const unauthenticated = await fetch(`${run.url}/turns/next`);
    expect(unauthenticated.status).toBe(401);
    expect(await unauthenticated.json()).toEqual({ error: 'bad-token' });
    await expect(wrong.nextTurn()).rejects.toMatchObject({ code: 'bad-token' });
    await expect(wrong.reply(turnId, { text: 'Wrong run' })).rejects.toMatchObject({ code: 'bad-token' });

    // fetch can rewrite Host. Use the native HTTP client to send the exact wire header.
    const foreignHost = await new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
      get(`${run.url}/turns/next`, {
        headers: { Host: 'example.test', Authorization: `Bearer ${run.token}` },
      }, incoming => {
        incoming.setEncoding('utf8');
        let body = '';
        incoming.on('data', chunk => { body += chunk; });
        incoming.on('end', () => resolve({ status: incoming.statusCode, body }));
        incoming.on('error', reject);
      }).on('error', reject);
    });
    expect(foreignHost.status).toBe(403);
    expect(JSON.parse(foreignHost.body)).toEqual({ error: 'request-refused' });
    await good.reply(turnId, { text: 'Valid' });
    await expect(result).resolves.toEqual({ turnId, reply: { text: 'Valid' } });
  });

  it.each([
    'not json',
    '[]',
    '{"text":" "}',
    '{"text":"both","toolCalls":[{"name":"read_report","input":{}}]}',
    '{"toolCalls":[]}',
    '{"toolCalls":[{"name":"read_report","input":[]}]}',
    '{"toolCalls":[{"name":" ","input":{}}]}',
    JSON.stringify({ text: 'x'.repeat(101 * 1024) }),
  ])('fails the active turn on malformed reply %#', async (body) => {
    const run = await start();
    const client = createExternalDriverClient(run);
    const result = expect(run.requestTurn(input)).rejects.toMatchObject({ code: 'malformed-reply' });
    const { turnId } = (await client.nextTurn())!;
    const response = await fetch(`${run.url}/turns/${turnId}/reply`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${run.token}`, 'Content-Type': 'application/json' },
      body,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'malformed-reply' });
    await result;
    expect(await client.nextTurn()).toBeNull();
  });

  it('maps malformed reply status to a typed client error', async () => {
    const run = await start();
    const client = createExternalDriverClient(run);
    const result = expect(run.requestTurn(input)).rejects.toMatchObject({ code: 'malformed-reply' });
    const { turnId } = (await client.nextTurn())!;
    await expect(client.reply(turnId, { text: '' })).rejects.toMatchObject({
      name: 'ExternalDriverError', code: 'malformed-reply',
    });
    await result;
  });

  it('times out unanswered turns, refuses concurrent calls, and releases the slot', async () => {
    const run = await start(25);
    const first = expect(run.requestTurn(input)).rejects.toMatchObject({ code: 'timeout' });
    await expect(run.requestTurn(input)).rejects.toMatchObject({ code: 'busy' });
    await first;
    const client = createExternalDriverClient(run);
    expect(await client.nextTurn()).toBeNull();
    await expect(run.requestTurn(input)).rejects.toMatchObject({ code: 'timeout' });
  });

  it('cancels active turns and pre-aborted turns, then closes pending work idempotently', async () => {
    const run = await start();
    const client = createExternalDriverClient(run);
    const controller = new AbortController();
    const result = expect(run.requestTurn(input, { signal: controller.signal })).rejects.toMatchObject({ code: 'cancelled' });
    const { turnId } = (await client.nextTurn())!;
    controller.abort();
    await result;
    await expect(client.reply(turnId, { text: 'Late' })).rejects.toMatchObject({ code: 'turn-not-found' });
    await expect(run.requestTurn(input, { signal: controller.signal })).rejects.toMatchObject({ code: 'cancelled' });

    const pending = expect(run.requestTurn(input)).rejects.toMatchObject({ code: 'closed' });
    const close = run.close();
    expect(run.close()).toBe(close);
    await close;
    await pending;
    await expect(run.requestTurn(input)).rejects.toMatchObject({ code: 'closed' });
    await expect(client.nextTurn()).rejects.toThrow();
  });

  it('never accepts a second reply even when the first body was already streaming', async () => {
    const run = await start();
    const client = createExternalDriverClient(run);
    const result = run.requestTurn(input);
    const { turnId } = (await client.nextTurn())!;
    const url = `${run.url}/turns/${turnId}/reply`;
    const slow = request(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${run.token}`, 'Content-Type': 'application/json', Expect: '100-continue' },
    });
    const response = new Promise<number | undefined>((resolve, reject) => {
      slow.on('response', incoming => { incoming.resume(); resolve(incoming.statusCode); });
      slow.on('error', reject);
    });
    try {
      const receivedHeaders = once(slow, 'continue');
      slow.flushHeaders();
      await receivedHeaders;
      slow.write('{"text":');
      await client.reply(turnId, { text: 'Winner' });
      slow.end('"Late"}');
      expect(await response).toBe(404);
      await expect(result).resolves.toEqual({ turnId, reply: { text: 'Winner' } });
    } finally {
      slow.destroy();
    }
  });

  it('rejects invalid deadlines and refuses to send tokens to foreign URLs', async () => {
    await expect(startExternalDriverRun({ turnTimeoutMs: 0 })).rejects.toBeInstanceOf(RangeError);
    await expect(startExternalDriverRun({ turnTimeoutMs: 2_147_483_648 })).rejects.toBeInstanceOf(RangeError);
    expect(() => createExternalDriverClient({ url: 'https://example.test', token: 'secret' })).toThrow(ExternalDriverError);
    expect(() => createExternalDriverClient({ url: 'http://127.0.0.1:1234/other', token: 'secret' })).toThrow(ExternalDriverError);
  });
});

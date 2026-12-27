import { createRecordingReporter } from '@jini-ai/core/errors/testing';
import { describe, expect, it } from 'vitest';
import {
  buildProtocolProxyTargetUrl,
  handleProtocolProxyRequest,
  schemeEntryUrl,
  type ProtocolProxyErrorBody,
} from '../protocol.js';

describe('buildProtocolProxyTargetUrl', () => {
  it('rewrites the incoming scheme/host onto the target base url, keeping path/search/hash', () => {
    const target = buildProtocolProxyTargetUrl({ targetBaseUrl: 'http://127.0.0.1:4000/', requestUrl: 'jini://app/foo/bar?x=1#y' });
    expect(target).toBe('http://127.0.0.1:4000/foo/bar?x=1#y');
  });
});

describe('handleProtocolProxyRequest', () => {
  it('proxies the request to the rewritten target url', async () => {
    let sawUrl: string | null = null;
    const response = await handleProtocolProxyRequest({ request: new Request('jini://app/hello'), targetBaseUrl: 'http://127.0.0.1:4000/' }, { fetchImpl: async ({ request: req }) => {
        sawUrl = req.url;
        return new Response('ok');
      } });
    expect(sawUrl).toBe('http://127.0.0.1:4000/hello');
    expect(await response.text()).toBe('ok');
  });

  it('returns safe 502 copy and the recorded incident ID without the request target', async () => {
    const id = 'ERR-1111-2222-3333-4444';
    const { reporter, reports } = createRecordingReporter({ ids: [id], iso: '2026-11-21T12:00:00.000Z' });
    const failure = new Error('private upstream text');
    const response = await handleProtocolProxyRequest({
      request: new Request('jini://app/private-slug?key=query-canary'), targetBaseUrl: 'http://127.0.0.1:4000/',
    }, { reporter, fetchImpl: async () => { throw failure; } });
    expect(response.status).toBe(502);
    const body = (await response.json()) as ProtocolProxyErrorBody;
    expect(body).toMatchObject({
      error: 'JINI_PROTOCOL_PROXY_FAILED', errorId: id, target: 'local-service',
      message: `The desktop app could not load this page from the local service. Reopen the page. (error ${id})`,
    });
    const serialized = JSON.stringify(body);
    for (const privateText of ['private-slug', 'query-canary', 'private upstream text', '127.0.0.1']) {
      expect(serialized).not.toContain(privateText);
    }
    expect(reports).toHaveLength(1);
    expect(reports[0]?.context.incidentId).toBe(id);
    expect(reports[0]?.error).toBe(failure);
  });

  it('classifies a known network code carried by the fetch rejection cause', async () => {
    const response = await handleProtocolProxyRequest({ request: new Request('jini://app/hello'), targetBaseUrl: 'http://127.0.0.1:4000/' }, { fetchImpl: async () => {
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect failed'), { code: 'ECONNREFUSED' }) });
    } });
    expect(response.status).toBe(502);
    const body = (await response.json()) as ProtocolProxyErrorBody;
    expect(body.code).toBe('ECONNREFUSED');
    expect(body.message).toContain('The local service refused the connection.');
  });

  it.each(['raw string failure', Object.assign(new Error('private'), { code: 'custom-private-code' })])('omits unknown diagnostic text and codes', async error => {
    const response = await handleProtocolProxyRequest({ request: new Request('jini://app/hello'), targetBaseUrl: 'http://127.0.0.1:4000/' }, { fetchImpl: async () => {
      throw error;
    } });
    expect(response.status).toBe(502);
    const body = (await response.json()) as ProtocolProxyErrorBody;
    expect(body.message).toBe('The desktop app could not load this page from the local service. Reopen the page.');
    expect(body.code).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('private');
    expect(JSON.stringify(body)).not.toContain('raw string failure');
  });
});

describe('schemeEntryUrl', () => {
  it('builds an entry url for the given scheme', () => {
    expect(schemeEntryUrl({ scheme: 'jini' })).toBe('jini://app/');
  });
});


it('adapts the rewritten Request to an injected native fetch when fetchImpl is absent', async () => {
  const received: Request[] = [];
  const nativeFetch: typeof globalThis.fetch = async input => {
    expect(input).toBeInstanceOf(Request);
    received.push(input as Request);
    return new Response('native');
  };
  const response = await handleProtocolProxyRequest({
    request: new Request('jini://app/path?x=1', { method: 'POST', headers: { 'x-host': 'test' }, body: 'payload' }),
    targetBaseUrl: 'http://127.0.0.1:4000/',
  }, { nativeFetch });
  expect(received).toHaveLength(1);
  expect(received[0]!.url).toBe('http://127.0.0.1:4000/path?x=1');
  expect(received[0]!.method).toBe('POST');
  expect(received[0]!.headers.get('x-host')).toBe('test');
  expect(await received[0]!.text()).toBe('payload');
  expect(await response.text()).toBe('native');
});

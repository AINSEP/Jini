import { describe, expect, it, vi } from 'vitest';
import { isLoopbackHostname } from '@jini-ai/core/net';
import {
  localOriginFromHeader,
  requireLocalDaemonRequest,
  validateLocalDaemonRequest,
} from '../local-daemon-request.js';

describe('isLoopbackHostname', () => {
  it('accepts localhost', () => {
    expect(isLoopbackHostname({ hostname: 'localhost' })).toBe(true);
    expect(isLoopbackHostname({ hostname: 'LOCALHOST' })).toBe(true);
  });

  it('accepts IPv6 loopback in bracketed and unbracketed forms', () => {
    expect(isLoopbackHostname({ hostname: '::1' })).toBe(true);
    expect(isLoopbackHostname({ hostname: '[::1]' })).toBe(true);
    expect(isLoopbackHostname({ hostname: '0:0:0:0:0:0:0:1' })).toBe(true);
  });

  it('accepts the 127.0.0.0/8 IPv4 range', () => {
    expect(isLoopbackHostname({ hostname: '127.0.0.1' })).toBe(true);
    expect(isLoopbackHostname({ hostname: '127.5.6.7' })).toBe(true);
  });

  it('rejects a non-loopback IPv4 address', () => {
    expect(isLoopbackHostname({ hostname: '8.8.8.8' })).toBe(false);
  });

  it('rejects a public hostname', () => {
    expect(isLoopbackHostname({ hostname: 'example.com' })).toBe(false);
  });

  it('rejects a falsy/empty hostname', () => {
    expect(isLoopbackHostname({ hostname: undefined })).toBe(false);
    expect(isLoopbackHostname({ hostname: '' })).toBe(false);
  });
});

describe('localOriginFromHeader', () => {
  // PARITY: the canonical hostname predicate preserves the guard's accepted and refused origins.
  it.each([
    ['http://LOCALHOST.:4173', 'http://localhost.:4173'],
    ['http://127.5.6.7:4173', 'http://127.5.6.7:4173'],
    ['http://[::1]:4173', 'http://[::1]:4173'],
    ['https://[0:0:0:0:0:0:0:1]:4173', 'https://[::1]:4173'],
    ['http://localhost.evil.example', null],
    ['http://127.0.0.1.evil.example', null],
    ['http://10.0.0.1:4173', null],
    ['http://[::ffff:127.0.0.1]:4173', null],
  ])('preserves loopback origin classification for %s', (value, expected) => {
    expect(localOriginFromHeader({ value })).toBe(expected);
  });

  it('parses a valid loopback origin', () => {
    expect(localOriginFromHeader({ value: 'http://127.0.0.1:4173' })).toBe('http://127.0.0.1:4173');
  });

  it('accepts https', () => {
    expect(localOriginFromHeader({ value: 'https://localhost:4173' })).toBe('https://localhost:4173');
  });

  it('returns null for a non-string / empty / literal "null" value', () => {
    expect(localOriginFromHeader({ value: undefined })).toBeNull();
    expect(localOriginFromHeader({ value: '' })).toBeNull();
    expect(localOriginFromHeader({ value: 'null' })).toBeNull();
  });

  it('returns null for a comma-separated (multi-value) header', () => {
    expect(localOriginFromHeader({ value: 'http://a, http://b' })).toBeNull();
  });

  it('returns null for a non-http(s) scheme', () => {
    expect(localOriginFromHeader({ value: 'ftp://127.0.0.1' })).toBeNull();
  });

  it('returns null when the origin carries a path, query, hash, or userinfo', () => {
    expect(localOriginFromHeader({ value: 'http://127.0.0.1/path' })).toBeNull();
    expect(localOriginFromHeader({ value: 'http://127.0.0.1/?q=1' })).toBeNull();
    expect(localOriginFromHeader({ value: 'http://user:pass@127.0.0.1' })).toBeNull();
  });

  it('returns null for a non-loopback host', () => {
    expect(localOriginFromHeader({ value: 'http://evil.example.com' })).toBeNull();
  });

  it('returns null for an unparseable value', () => {
    expect(localOriginFromHeader({ value: '::::' })).toBeNull();
  });
});

function makeRequest(opts: { remoteAddress?: string; host?: unknown; origin?: string }) {
  return {
    socket: { remoteAddress: opts.remoteAddress },
    get: (name: string) => {
      const key = name.toLowerCase();
      if (key === 'host') return opts.host;
      if (key === 'origin') return opts.origin;
      return undefined;
    },
  } as any;
}

describe('validateLocalDaemonRequest', () => {
  it.each(['localhost', '127.0.0.1:4173', 'LocalHost.', '[::1]:4173'])('accepts the loopback Host %s', (host) => {
    const req = makeRequest({ remoteAddress: '127.0.0.1', host });
    expect(validateLocalDaemonRequest({ req })).toEqual({ ok: true, origin: null });
  });

  it.each([
    undefined, null, 42, {}, '', '   ', '::::', '.', 'local host', 'user@localhost', 'user:pass@localhost',
    'localhost,localhost', 'localhost/path', 'localhost?', 'localhost?q=1', '127.0.0.1:4173?',
    '[::1]:4173?x=1', 'localhost#', 'localhost#fragment', 'localhost\\path', 'localhost:no', '[::1]:65536',
  ])('rejects the malformed Host %p', (host) => {
    const req = makeRequest({ remoteAddress: '127.0.0.1', host });
    expect(validateLocalDaemonRequest({ req })).toMatchObject({ ok: false, details: { header: 'host' } });
  });

  it('accepts a loopback peer + loopback host + no Origin header', () => {
    const req = makeRequest({ remoteAddress: '127.0.0.1', host: '127.0.0.1:4173' });
    expect(validateLocalDaemonRequest({ req })).toEqual({ ok: true, origin: null });
  });

  it('accepts a loopback peer + loopback host + a matching loopback Origin', () => {
    const req = makeRequest({ remoteAddress: '127.0.0.1', host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173' });
    expect(validateLocalDaemonRequest({ req })).toEqual({ ok: true, origin: 'http://127.0.0.1:4173' });
  });

  it('rejects a non-loopback peer address', () => {
    const req = makeRequest({ remoteAddress: '10.0.0.5', host: '127.0.0.1:4173' });
    expect(validateLocalDaemonRequest({ req })).toEqual({
      ok: false,
      message: 'request peer must be a loopback address',
      details: { peer: 'remoteAddress' },
    });
  });

  it('rejects a non-loopback Host header', () => {
    const req = makeRequest({ remoteAddress: '127.0.0.1', host: 'evil.example.com' });
    expect(validateLocalDaemonRequest({ req })).toEqual({
      ok: false,
      message: 'request host must be a loopback daemon address',
      details: { header: 'host' },
    });
  });

  it('rejects an unparseable Host header', () => {
    const req = makeRequest({ remoteAddress: '127.0.0.1' });
    expect(validateLocalDaemonRequest({ req })).toMatchObject({ ok: false, details: { header: 'host' } });
  });

  it('rejects a non-loopback Origin header', () => {
    const req = makeRequest({ remoteAddress: '127.0.0.1', host: '127.0.0.1:4173', origin: 'http://evil.example.com' });
    expect(validateLocalDaemonRequest({ req })).toEqual({
      ok: false,
      message: 'request origin must be a loopback daemon origin',
      details: { header: 'origin' },
    });
  });
});

describe('requireLocalDaemonRequest', () => {
  it.each(['localhost?', '127.0.0.1:4173?x=1', '[::1]:4173?'])('refuses a loopback Host containing a query delimiter (%s)', (host) => {
    const req = makeRequest({ remoteAddress: '127.0.0.1', host });
    const res = makeRes();
    const next = vi.fn();
    requireLocalDaemonRequest({ req, res: res as any, next });
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ error: { code: 'FORBIDDEN', message: 'request host must be a loopback daemon address', details: { header: 'host' } } });
    expect(res.setHeader).not.toHaveBeenCalled();
  });
  function makeRes() {
    return {
      setHeader: vi.fn(),
      status: vi.fn().mockReturnThis(),
      json: vi.fn().mockReturnThis(),
    };
  }

  it('rejects a non-loopback request with 403 and does not call next()', () => {
    const req = makeRequest({ remoteAddress: '10.0.0.5', host: '127.0.0.1:4173' });
    const res = makeRes();
    const next = vi.fn();

    requireLocalDaemonRequest({ req, res: res as any, next });

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
      error: { code: 'FORBIDDEN', message: 'request peer must be a loopback address', details: { peer: 'remoteAddress' } },
    });
  });

  it('sets CORS headers scoped to the validated Origin and calls next() on a valid request', () => {
    const req = makeRequest({ remoteAddress: '127.0.0.1', host: '127.0.0.1:4173', origin: 'http://127.0.0.1:4173' });
    const res = makeRes();
    const next = vi.fn();

    requireLocalDaemonRequest({ req, res: res as any, next });

    expect(res.setHeader).toHaveBeenCalledWith('Vary', 'Origin');
    expect(res.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Origin', 'http://127.0.0.1:4173');
    expect(res.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    expect(res.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Headers', 'Content-Type');
    expect(res.setHeader).toHaveBeenCalledWith('Access-Control-Max-Age', '600');
    expect(next).toHaveBeenCalledOnce();
  });

  it('omits Access-Control-Allow-Origin when the request carried no Origin header, but still calls next()', () => {
    const req = makeRequest({ remoteAddress: '127.0.0.1', host: '127.0.0.1:4173' });
    const res = makeRes();
    const next = vi.fn();

    requireLocalDaemonRequest({ req, res: res as any, next });

    expect(res.setHeader).not.toHaveBeenCalledWith('Access-Control-Allow-Origin', expect.anything());
    expect(next).toHaveBeenCalledOnce();
  });
});

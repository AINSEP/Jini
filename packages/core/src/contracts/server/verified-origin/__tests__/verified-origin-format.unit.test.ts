import { describe, expect, it } from 'vitest';
import { composeOriginUrl } from '../compose-origin-url.js';
import { formatVerifiedOrigin, type VerifiedOrigin } from '../types.js';

const evidence = { verifiedAt: '2026-11-29T00:00:00.000Z', source: 'dev-capability' } as const;
const cases: { name: string; origin: VerifiedOrigin; expected: string }[] = [
  { name: 'HTTPS without a port or base path', origin: { ...evidence, scheme: 'https', host: 'example.test' }, expected: 'https://example.test' },
  { name: 'HTTP without a port', origin: { ...evidence, scheme: 'http', host: 'localhost', basePath: '/dev' }, expected: 'http://localhost/dev' },
  { name: 'the HTTPS default port', origin: { ...evidence, scheme: 'https', host: 'example.test', port: 443, basePath: '/shop' }, expected: 'https://example.test/shop' },
  { name: 'the HTTP default port', origin: { ...evidence, scheme: 'http', host: 'localhost', port: 80, basePath: '/dev' }, expected: 'http://localhost/dev' },
  { name: 'port 80 on HTTPS', origin: { ...evidence, scheme: 'https', host: 'example.test', port: 80, basePath: '/secure' }, expected: 'https://example.test:80/secure' },
  { name: 'port 443 on HTTP', origin: { ...evidence, scheme: 'http', host: 'localhost', port: 443, basePath: '/plain' }, expected: 'http://localhost:443/plain' },
  { name: 'a nonstandard HTTPS port and encoded base path', origin: { ...evidence, scheme: 'https', host: 'example.test', port: 8443, basePath: '/sites/a%20b/' }, expected: 'https://example.test:8443/sites/a%20b/' },
  { name: 'a bracketed IPv6 listener and root path', origin: { ...evidence, scheme: 'http', host: '[::1]', port: 8080, basePath: '/' }, expected: 'http://[::1]:8080/' },
  { name: 'an explicitly empty base path', origin: { ...evidence, scheme: 'https', host: 'example.test', port: 443, basePath: '' }, expected: 'https://example.test' },
];

describe.each([
  { name: 'composeOriginUrl', format: composeOriginUrl },
  { name: 'formatVerifiedOrigin', format: formatVerifiedOrigin },
])('$name canonical URL formatting', ({ format }) => {
  it.each(cases)('formats $name without changing the evidence', ({ origin, expected }) => {
    const before = { ...origin };
    expect(format({ origin })).toBe(expected);
    expect(origin).toEqual(before);
  });
});

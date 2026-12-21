import { describe, expect, it } from 'vitest';
import { createIssuerBoundDiscoveryPolicy } from '../../src/discovery-policy.js';

import { createOAuthUrlGuard } from '../../src/endpoint-safety.js';
import { OAuthError } from '../../src/errors.js';

const issuer = 'https://auth.example/tenant';
const keys = ['authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'device_authorization_endpoint'];

describe('issuer-bound metadata characterization', () => {
  it('accepts missing issuer and absent or null endpoints', () => {
    const policy = createIssuerBoundDiscoveryPolicy({});
    expect(policy.assertMetadata({ issuer, document: {} })).toBeUndefined();
    expect(policy.assertMetadata({ issuer, document: Object.fromEntries(keys.map(key => [key, null])) })).toBeUndefined();
    expect(policy.assertMetadata({ issuer, document: { issuer, authorization_endpoint: undefined,
      token_endpoint: 'https://AUTH.example:443/token' } })).toBeUndefined();
  });

  it.each(['https://auth.example/tenant/', 'https://other.example/tenant', null, 7])
    ('rejects issuer substitution by exact equality: %s', advertised => {
      expect(() => createIssuerBoundDiscoveryPolicy({}).assertMetadata({ issuer, document: { issuer: advertised } }))
        .toThrow(expect.objectContaining({ code: 'OAUTH_UNSAFE_ENDPOINT', message: 'OAuth metadata issuer does not equal the requested issuer' }));
    });

  it.each(keys)('accepts credential-free HTTPS for %s on any origin', key => {
    const policy = createIssuerBoundDiscoveryPolicy({});
    for (const endpoint of ['https://auth.example/other/path?query=1', 'https://other.example/token', 'https://auth.example:444/token']) {
      expect(policy.assertMetadata({ issuer, document: { [key]: endpoint } })).toBeUndefined();
    }
  });

  it.each(keys)('requires HTTPS and prohibits userinfo for %s', key => {
    const policy = createIssuerBoundDiscoveryPolicy({});
    const rejected = [
      ['http://auth.example/token', 'must use HTTPS'],
      ['http://other.example/token', 'must use HTTPS'],
      ['https://user@auth.example/token', 'must not contain a username or password'],
      ['https://:secret@auth.example/token', 'must not contain a username or password'],
    ];
    for (const [endpoint, reason] of rejected) {
      expect(() => policy.assertMetadata({ issuer, document: { [key]: endpoint } }))
        .toThrow(expect.objectContaining({ code: 'OAUTH_UNSAFE_ENDPOINT',
          message: `OAuth metadata ${key} ${reason}`,
          operatorAction: 'Check the authorization server issuer and discovery endpoints before connecting.' }));
    }
  });

  it.each(keys)('refuses malformed and non-string values of %s', key => {
    const policy = createIssuerBoundDiscoveryPolicy({});
    for (const endpoint of ['', '/relative', 'https://[invalid', 3, false, {}, []]) {
      expect(() => policy.assertMetadata({ issuer, document: { [key]: endpoint } }))
        .toThrow(expect.objectContaining({ code: 'OAUTH_UNSAFE_ENDPOINT', message: `OAuth metadata ${key} is not an absolute HTTPS URL` }));
    }
  });

  it('preserves native URL errors for an invalid requested issuer', () => {
    expect(() => createIssuerBoundDiscoveryPolicy({}).assertMetadata({ issuer: '/relative', document: {} })).toThrow(TypeError);
  });
});

describe('host-guarded metadata', () => {
  it.each(['127.0.0.1', '[::1]', 'localhost', '[::ffff:127.0.0.1]', 'localhost.'])(
    'binds explicitly permitted loopback endpoints on %s', host => {
      const labels: string[] = [];
      const guard = createOAuthUrlGuard({ assertAllowed: ({ label }) => labels.push(label) }, { allowLoopbackHttp: true });
      const origin = `http://${host}:8080`;
      createIssuerBoundDiscoveryPolicy({}, { guard }).assertMetadata({
        issuer: `${origin}/issuer`, document: { device_authorization_endpoint: `${origin}/device` },
      });
      expect(labels).toEqual(['authorization server issuer', 'discovered device authorization endpoint']);
    },
  );

  it('preserves the requested issuer guard error even for an empty document', () => {
    const denial = new OAuthError({
      code: 'OAUTH_UNSAFE_ENDPOINT', message: 'authorization server issuer: blocked', operatorAction: 'Use a public issuer.',
    });
    const guard = createOAuthUrlGuard({ assertAllowed: () => { throw denial; } });
    expect(() => createIssuerBoundDiscoveryPolicy({}, { guard }).assertMetadata({
      issuer: 'https://10.0.0.1/issuer', document: {},
    })).toThrow(denial);
  });
});

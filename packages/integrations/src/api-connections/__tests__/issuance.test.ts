import { describe, expect, it } from 'vitest';
import { matchesIssuance } from '../issuance.js';
import type { GrantKey, IssuanceV2 } from '../index.js';

const key: GrantKey = { owner: 'owner', server: 'server', incarnation: 'incarnation', grant: 'grant' };
const issuance: IssuanceV2 = {
  schema: 2, key, issuer: 'https://issuer.example', client: { clientId: 'static-client', authMethod: 'none' },
  registration: { kind: 'static', revision: 'config-1' }, tokenEndpoint: 'https://issuer.example/token',
  resource: null, scopes: ['read', 'items:write'],
};
const client = { clientId: 'registered', authMethod: 'client_secret_basic', clientSecret: 'sealed-secret' } as const;
const registration = {
  kind: 'dynamic', endpoint: 'https://issuer.example/register',
  registered: { clientId: client.clientId, clientSecret: client.clientSecret, tokenEndpointAuthMethod: client.authMethod,
    registrationClientUri: null, clientIdIssuedAt: 100, clientSecretExpiresAt: 0 },
} as const;
const dynamic = { ...issuance, client, registration, resource: 'https://resource.example/audience' };

describe('authenticated OAuth issuance evidence', () => {
  it('accepts a static config revision with a proven omitted resource', () => {
    expect(matchesIssuance(issuance, key)).toBe(true);
  });

  it('accepts the original dynamic response and exact resource', () => {
    expect(matchesIssuance(dynamic, key)).toBe(true);
  });

  it.each(['owner', 'server', 'incarnation', 'grant'] as const)('refuses different %s', coordinate => {
    expect(matchesIssuance(issuance, { ...key, [coordinate]: 'replacement' })).toBe(false);
  });

  it('accepts a dynamic POST-secret client, management URL and non-HTTP resource identifier', () => {
    expect(matchesIssuance({ ...dynamic, resource: 'urn:resource:example', client: { ...client, authMethod: 'client_secret_post' },
      registration: { ...registration, registered: { ...registration.registered, tokenEndpointAuthMethod: 'client_secret_post',
        registrationClientUri: 'https://issuer.example/clients/registered', clientIdIssuedAt: null } } }, key)).toBe(true);
  });

  it('accepts a public client whose response also included an unused secret', () => {
    expect(matchesIssuance({ ...dynamic, client: { ...client, authMethod: 'none' },
      registration: { ...registration, registered: { ...registration.registered, tokenEndpointAuthMethod: 'none' } } }, key)).toBe(true);
  });

  it.each([
    ['null envelope content', null],
    ['array in place of an envelope', []],
    ['unrecognized schema', { ...issuance, schema: 1 }],
    ['missing grant key', { ...issuance, key: undefined }],
    ['empty grant identity', { ...issuance, key: { ...key, grant: '' } }],
    ['absent client', { ...issuance, client: null }],
    ['missing client id', { ...issuance, client: { authMethod: 'none' } }],
    ['malformed public client secret', { ...issuance, client: { ...issuance.client, clientSecret: 42 } }],
    ['missing confidential client secret', { ...issuance, client: { ...issuance.client, authMethod: 'client_secret_basic' } }],
    ['unknown client auth method', { ...issuance, client: { ...issuance.client, authMethod: 'custom' } }],
    ['missing registration', { ...issuance, registration: undefined }],
    ['unknown registration kind', { ...issuance, registration: { kind: 'cache' } }],
    ['missing registration response', { ...dynamic, registration: { ...registration, registered: null } }],
    ['different dynamic client id', { ...dynamic, registration: { ...registration, registered: { ...registration.registered, clientId: 'replacement' } } }],
    ['invalid client issuance time', { ...dynamic, registration: { ...registration, registered: { ...registration.registered, clientIdIssuedAt: 'yesterday' } } }],
    ['negative client secret expiry', { ...dynamic, registration: { ...registration, registered: { ...registration.registered, clientSecretExpiresAt: -1 } } }],
    ['fractional client secret expiry', { ...dynamic, registration: { ...registration, registered: { ...registration.registered, clientSecretExpiresAt: 0.5 } } }],
    ['invalid URL syntax', { ...issuance, issuer: 'https://[' }],
    ['token endpoint with a password', { ...issuance, tokenEndpoint: 'https://:pass@issuer.example/token' }],
    ['resource with username', { ...issuance, resource: 'https://user@issuer.example' }],
    ['resource with password', { ...issuance, resource: 'https://:pass@issuer.example' }],
    ['resource with no scheme', { ...issuance, resource: '/relative' }],
    ['missing scope list', { ...issuance, scopes: null }],
    ['non-string scope', { ...issuance, scopes: [42] }],
    ['sparse scope list', { ...issuance, scopes: Array(1) }],
    ['absent resource evidence', { ...issuance, resource: undefined }],
    ['missing static revision', { ...issuance, registration: { kind: 'static' } }],
    ['missing dynamic registration endpoint', { ...dynamic, registration: { ...registration, endpoint: undefined } }],
    ['different dynamic secret', { ...dynamic, registration: { ...registration, registered: { ...registration.registered, clientSecret: 'replacement' } } }],
    ['different dynamic auth method', { ...dynamic, registration: { ...registration, registered: { ...registration.registered, tokenEndpointAuthMethod: 'client_secret_post' } } }],
    ['issuer with a fragment', { ...issuance, issuer: 'https://issuer.example/#fragment' }],
    ['HTTP token endpoint', { ...issuance, tokenEndpoint: 'http://issuer.example/token' }],
    ['token endpoint with user info', { ...issuance, tokenEndpoint: 'https://user:pass@issuer.example/token' }],
    ['unsafe registered client link', { ...dynamic, registration: { ...registration, registered: { ...registration.registered, registrationClientUri: 'javascript:bad' } } }],
    ['scope with an embedded separator', { ...issuance, scopes: ['read write'] }],
  ])('refuses %s', (_label, evidence) => {
    expect(matchesIssuance(evidence, key)).toBe(false);
  });
});

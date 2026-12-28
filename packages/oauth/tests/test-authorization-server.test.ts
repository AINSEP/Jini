import { expect, it } from 'vitest';
import { beginAuthorizationCode, completeAuthorizationCode, fetchAuthorizationServerMetadata } from '../src/index.js';
import { createPendingAuthorizationStore, createTestAuthorizationServer } from '../src/testing/index.js';
import { deriveCodeChallenge } from '../src/pkce.js';
import { fixturePorts } from './fixtures.js';
import { TEST_CLIENT, TEST_PROVIDER } from './helpers.js';

const redirectUri = 'https://client.example.test/callback';

it('discovers the test server and completes a public-client authorization code flow', async () => {
  const server = createTestAuthorizationServer({ clientId: TEST_CLIENT.clientId, redirectUri });
  const ports = { ...fixturePorts, fetchFn: server.fetchFn };
  const metadata = await fetchAuthorizationServerMetadata({ ...ports, issuer: server.issuer });
  expect(metadata).toMatchObject({
    issuer: server.issuer,
    authorizationEndpoint: server.authorizationEndpoint,
    tokenEndpoint: server.tokenEndpoint,
    codeChallengeMethodsSupported: ['S256'],
  });
  const provider = { ...TEST_PROVIDER, authorizationEndpoint: server.authorizationEndpoint, tokenEndpoint: metadata.tokenEndpoint };
  const pending = createPendingAuthorizationStore(ports);
  const flow = { ...ports, provider, pending, ownerKey: 'test-owner', client: TEST_CLIENT };
  const started = await beginAuthorizationCode({
    ...flow, redirectUri, options: { ...ports.options, redirectUris: [redirectUri] },
  });
  const callback = server.authorize({ url: started.authorizationUrl });
  expect(callback.origin + callback.pathname).toBe(redirectUri);
  expect(callback.searchParams.get('state')).toBe(started.state);
  const code = callback.searchParams.get('code');
  const state = callback.searchParams.get('state');
  if (!code || !state) throw new Error('Missing authorization callback fields');
  const tokens = await completeAuthorizationCode({ ...flow, params: { code, state } });
  expect(tokens).toMatchObject({ accessToken: 'test-token-test-code-1', scopes: ['images:generate'] });
});

it('binds an issued code to the client, callback and verifier and consumes it once', async () => {
  const server = createTestAuthorizationServer({ clientId: TEST_CLIENT.clientId, redirectUri });
  const verifier = 'a'.repeat(43);
  const url = new URL(server.authorizationEndpoint);
  url.search = new URLSearchParams({
    response_type: 'code', client_id: TEST_CLIENT.clientId, redirect_uri: redirectUri,
    code_challenge_method: 'S256', code_challenge: deriveCodeChallenge({ codeVerifier: verifier }),
  }).toString();
  const callback = server.authorize({ url });
  const body = {
    grant_type: 'authorization_code', client_id: TEST_CLIENT.clientId, redirect_uri: redirectUri,
    code: callback.searchParams.get('code') ?? '', code_verifier: verifier,
  };
  const redeem = (overrides = {}) => server.fetchFn({ url: server.tokenEndpoint }, {
    method: 'POST', body: new URLSearchParams({ ...body, ...overrides }),
  });

  expect((await redeem({ client_id: 'other-client' })).status).toBe(400);
  expect((await redeem({ redirect_uri: 'https://other.example.test/callback' })).status).toBe(400);
  expect((await redeem({ code_verifier: 'b'.repeat(43) })).status).toBe(400);
  expect((await redeem()).status).toBe(200);
  const repeated = await redeem();
  expect(repeated.status).toBe(400);
  expect(await repeated.json()).toEqual({ error: 'invalid_grant' });
});

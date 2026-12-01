import { expect, test, vi } from 'vitest';
import { fetchAuthorizationServerMetadata } from '../../../src/discovery.js';
import { fixtureGuard } from '../../fixtures.js';

test('disabling issuer binding still refuses a document without the required issuer', async () => {
  const fetchFn = vi.fn(async () => Response.json({ token_endpoint: 'https://issuer.example/token' }));
  await expect(fetchAuthorizationServerMetadata({ issuer: 'https://issuer.example/tenant', guard: fixtureGuard, fetchFn },
    { metadataPolicy: { assertMetadata() {} } })).rejects.toMatchObject({ name: 'OAuthError', code: 'OAUTH_MALFORMED_RESPONSE',
    message: 'the OAuth metadata endpoint did not return a JSON object' });
  expect(fetchFn).toHaveBeenCalledOnce();
});

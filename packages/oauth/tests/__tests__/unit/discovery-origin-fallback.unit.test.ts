import { expect, test, vi } from 'vitest';
import { fetchAuthorizationServerMetadata, type OAuthDiscoveryDeps } from '../../../src/discovery.js';
import { fixtureGuard } from '../../fixtures.js';

const issuer = 'https://issuer.example/tenant';
const scopedPaths = [
  '/.well-known/oauth-authorization-server/tenant',
  '/.well-known/openid-configuration/tenant',
  '/tenant/.well-known/openid-configuration',
];
const document = { issuer, token_endpoint: 'https://issuer.example/token' };

function metadataFixture({ rootPath, metadata = document }: { rootPath: string; metadata?: typeof document }) {
  const paths: string[] = [];
  const fetchFn = vi.fn<OAuthDiscoveryDeps['fetchFn']>(async ({ url }) => {
    const path = new URL(String(url)).pathname;
    paths.push(path);
    return path === rootPath ? Response.json(metadata) : new Response(null, { status: 404 });
  });
  return { deps: { issuer, guard: fixtureGuard, fetchFn }, paths };
}

test.each([undefined, false])('origin fallback stays opt-in (%s)', async allowOriginFallback => {
  const f = metadataFixture({ rootPath: '/.well-known/oauth-authorization-server' });
  await expect(fetchAuthorizationServerMetadata(f.deps, allowOriginFallback === undefined ? {} : { allowOriginFallback }))
    .rejects.toMatchObject({ code: 'OAUTH_INVALID_REQUEST' });
  expect(f.paths).toEqual(scopedPaths);
});

test.each(['/.well-known/oauth-authorization-server', '/.well-known/openid-configuration'])(
  'origin fallback tries %s only after all tenant candidates', async rootPath => {
    const f = metadataFixture({ rootPath });
    expect(await fetchAuthorizationServerMetadata(f.deps, { allowOriginFallback: true }))
      .toMatchObject({ issuer, tokenEndpoint: document.token_endpoint });
    expect(f.paths).toEqual([...scopedPaths, '/.well-known/oauth-authorization-server',
      ...(rootPath.endsWith('openid-configuration') ? [rootPath] : [])]);
  });

test('origin fallback still enforces issuer binding', async () => {
  const f = metadataFixture({ rootPath: '/.well-known/oauth-authorization-server', metadata: { ...document, issuer: 'https://issuer.example' } });
  await expect(fetchAuthorizationServerMetadata(f.deps, { allowOriginFallback: true }))
    .rejects.toMatchObject({ code: 'OAUTH_UNSAFE_ENDPOINT', message: 'OAuth metadata issuer does not equal the requested issuer' });
  expect(f.paths).toEqual([...scopedPaths, '/.well-known/oauth-authorization-server']);
});

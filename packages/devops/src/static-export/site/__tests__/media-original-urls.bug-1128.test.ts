import { expect, it } from 'vitest';
import { rewriteMediaOriginalUrls } from '../media-original-urls.js';
import type { ExportMediaUrlDeps } from '../media-original-urls.js';

it('BUG J-B45: rewrites media only on the verified custom port', async () => {
  const deps: ExportMediaUrlDeps<{ status: string; kind: string; source: { sha256: string } }> = {
    workspaceId: 'site',
    originRegistry: { canonicalOrigin: async () => ({ scheme: 'https', host: 'own.example', port: 8443,
      source: 'workspace-setting', verifiedAt: '2026-11-25T00:00:00Z' }) },
    findMedia: async ({ idOrSlug }) => idOrSlug === 'key' ? { status: 'active', kind: 'image', source: { sha256: 'hash' } } : null,
    resolveContentTypes: async () => new Map([['hash', 'image/png']]),
    mediaPublicPath: () => '/m/key/original.png?v=hash',
  };
  const body = '<img src="https://own.example:8443/m/key/original"><img src="https://own.example/m/key/original">';

  expect(await rewriteMediaOriginalUrls({ body, deps })).toBe(
    '<img src="https://own.example:8443/m/key/original.png?v=hash"><img src="https://own.example/m/key/original">');
});

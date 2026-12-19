import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const manifest = createRequire(import.meta.url)('./package.json') as { exports: { './zod': { import: string } } };
// Resolve the legacy peer from its isolated install so the renderer workspace only installs Zod 4.
const fixtureRequire = createRequire(new URL('./fixtures/zod-325-install/package.json', import.meta.url));
const source = manifest.exports['./zod'].import.replace('./dist/', './src/').replace(/\.js$/u, '.ts');

export default defineConfig({
  resolve: { alias: [
    { find: '@jini-ai/mcp/zod', replacement: fileURLToPath(new URL(source, import.meta.url)) },
    // Force both the adapter and fixtures onto the peer, including a mistaken import of the v3 root.
    { find: /^zod(?=\/|$)/u, replacement: 'zod',
      customResolver: specifier => fixtureRequire.resolve(specifier) },
  ] },
  test: { include: ['fixtures/zod-325-peer.ts'] },
});

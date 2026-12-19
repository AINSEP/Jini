import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const manifest = createRequire(import.meta.url)('./package.json') as { exports: { './zod': { import: string } } };
const source = manifest.exports['./zod'].import.replace('./dist/', './src/').replace(/\.js$/u, '.ts');

export default defineConfig({
  resolve: { alias: [
    { find: '@jini-ai/mcp/zod', replacement: fileURLToPath(new URL(source, import.meta.url)) },
    // Force both the adapter and fixtures onto the peer, including a mistaken import of the v3 root.
    { find: /^zod(?=\/|$)/u, replacement: 'zod-325',
      customResolver: specifier => fileURLToPath(import.meta.resolve(specifier)) },
  ] },
  test: { include: ['fixtures/zod-325-peer.ts'] },
});

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { expect, it } from 'vitest';

it('advertises the package version from a standalone HTTP bundle with no manifest', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'jini-mcp-bundle-'));
  const bundle = join(directory, 'snapshot', 'app', 'mcp', 'handler.mjs');
  const adapter = fileURLToPath(new URL('../adapters/mcp-http-handler.ts', import.meta.url));
  const { version } = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string };
  try {
    await build({ bundle: true, platform: 'node', format: 'esm', outfile: bundle,
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
      stdin: { resolveDir: dirname(adapter), contents: `
        import { createMcpHttpHandler } from ${JSON.stringify(adapter)};
        const handler = createMcpHttpHandler({ providerTools: [], call: () => ({ content: [] }) }, { resolveContext: () => ({}) });
        const result = await handler(new Request('https://fixture.test/mcp', {
          method: 'POST', headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {
            protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'bundle-fixture', version: '1' },
          } }),
        }));
        process.stdout.write(JSON.stringify(await result.json()));
      ` },
    });
    const handshake = execFileSync(process.execPath, [bundle], { cwd: directory, encoding: 'utf8', timeout: 5_000 });
    expect(JSON.parse(handshake)).toMatchObject({ result: { serverInfo: { name: 'jini-mcp', version } } });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildSync } from 'esbuild';
import ts from 'typescript';
import { expect, test, vi } from 'vitest';
import { pageCases, sensitiveCases } from '../../packages/observability/src/__tests__/page-message.fixtures.js';
import { redactPageMessage } from '../../packages/observability/src/redaction/page-message.js';
import { launchChromium } from '../browser-tests/canvas-runtime.mjs';
import { copyRuntimeTree, fixture, pack, packages, run } from '../testing/packed-fixture.js';

async function packedSource(dir: string): Promise<string> {
  copyRuntimeTree(dir, 'js-tokens', join(packages, 'observability/node_modules/js-tokens'));
  await Promise.all([pack(dir, 'core'), pack(dir, 'observability')]);
  const entry = "export { redactPageMessage, pageMessageRedactorSource } from '@jini-ai/observability/redaction/secrets-only';";
  buildSync({
    stdin: { contents: entry, resolveDir: dir },
    platform: 'browser', format: 'esm', target: 'es2022', bundle: true, minify: true,
    outfile: join(dir, 'bundle.mjs'),
  });
  const result = run(dir, `
    import assert from 'node:assert/strict';
    import { pageMessageRedactorSource, redactPageMessage } from './bundle.mjs';
    const source = pageMessageRedactorSource();
    assert.equal(source, '(' + redactPageMessage.toString() + ')');
    process.stdout.write(source);
  `);
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

function checkBindings(dir: string, source: string): void {
  // Check even unexecuted branches for injected helpers. Only ECMAScript globals are available.
  const file = join(dir, 'standalone.js');
  writeFileSync(file, source);
  const program = ts.createProgram([file], {
    allowJs: true, checkJs: true, noEmit: true, types: [], lib: ['lib.es2022.d.ts'],
    target: ts.ScriptTarget.ES2022, skipLibCheck: true,
  });
  expect(ts.getPreEmitDiagnostics(program).map(issue => issue.messageText)).toEqual([]);
}

async function browserResults(source: string, inputs: unknown[]): Promise<unknown> {
  // Only the fixed expression enters executable script. The corpus travels as inert data.
  const data = Buffer.from(JSON.stringify(inputs)).toString('base64');
  const html = `<!doctype html>
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-Zml4dHVyZQ=='">
    <body data-input="${data}"><script nonce="Zml4dHVyZQ==">
      const redact = ${source};
      const inputs = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(document.body.dataset.input), c => c.charCodeAt(0))));
      document.body.textContent = JSON.stringify(inputs.map(input => {
        try { return redact(input); } catch (error) { return error.name; }
      }));
    </script>`;
  const server = createServer((_request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(html);
  });
  const cleanup: (() => Promise<void>)[] = [];
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    // The shared harness defaults to Chromium, but hosted Linux runners ship Chrome.
    if (existsSync('/usr/bin/google-chrome')) vi.stubEnv('CANVAS_CHROMIUM_BIN', 'google-chrome');
    const page = await launchChromium({ after: (fn: () => Promise<void>) => cleanup.unshift(fn) });
    const navigation = await page.open('http://127.0.0.1:' + port);
    expect(navigation.errorText).toBeUndefined();
    await page.waitFor('location.protocol === "http:" && document.readyState === "complete"');
    expect(await page.eval('document.body.textContent.startsWith("[")')).toBe(true);
    expect(await page.eval('document.querySelectorAll("script").length')).toBe(0);
    return JSON.parse(await page.eval('document.body.textContent'));
  } finally {
    server.close();
    vi.unstubAllEnvs();
    for (const close of cleanup) await close();
  }
}

test('packed minified page redactor runs alone in a fresh nonce-only browser realm', async () => {
  const dir = fixture('diagnostics-page-');
  try {
    const source = await packedSource(dir);
    expect(source).not.toMatch(/<\/script/i);
    checkBindings(dir, source);
    const inputs = [
      ...pageCases.map(([text, limit]) => ({ text, limit })),
      ...sensitiveCases.map(text => ({ text, limit: 500 })),
    ];
    const expected = inputs.map(input => redactPageMessage(input));
    expect(await browserResults(source, [...inputs, { text: '', limit: -1 }, { text: {}, limit: 500 }]))
      .toEqual([...expected, 'RangeError', '']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 90000);

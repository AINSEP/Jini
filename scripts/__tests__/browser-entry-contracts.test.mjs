import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'vitest';
import { fileURLToPath, pathToFileURL } from 'node:url';

const web = createRequire(new URL('../../examples/reference-web/package.json', import.meta.url));
const { build } = await import(pathToFileURL(web.resolve('vite')).href);

async function checkBrowserEntry(pkg, subpath) {
  const root = fileURLToPath(new URL(`../../packages/${pkg}/`, import.meta.url));
  const entry = `@jini-ai/${pkg}/${subpath}`;
  const { output } = await build({
    root, configFile: false, logLevel: 'silent',
    plugins: [{
      name: 'consumer',
      resolveId(id) { if (id === 'consumer') return root + 'consumer.js'; },
      load(id) {
        if (id === root + 'consumer.js') return `import * as api from '${entry}'; globalThis.api = api;`;
      },
    }],
    build: { target: 'esnext', write: false, minify: false, rollupOptions: { input: 'consumer' } },
  });
  const main = output.find(chunk => chunk.type === 'chunk' && chunk.isEntry);
  assert.ok(main);
  assert.equal(main.imports.length, 0);
  assert.ok(!main.code.includes('__vite-browser-external'), `${entry} loaded a Node built-in during browser startup`);
  assert.ok(!main.code.includes('__vite_browser_external'), `${entry} loaded a Node built-in during browser startup`);
}

test('member tool discovery needs no native binding at browser startup', () =>
  checkBrowserEntry('user-management', 'members/tool-registrations'));

test('API connection contributions can parse module paths in a browser', () =>
  checkBrowserEntry('integrations', 'api-connections/contribution'));

for (const [pkg, subpath] of [
  ['devops', 'deploy/site/publish-candidate'],
  ['devops', 'backup/site/import-verifier-projection'],
  ['analytics', 'site/forwarding'],
  ['analytics', 'site/config.settings'],
  ['analytics', 'site/jini-adapters'],
  ['analytics', 'public-http/routes/analytics-ingest'],
  ['user-management', 'newsletter/delivery/tool-registrations'],
  ['user-management', 'newsletter/delivery/tool-bindings'],
  ['user-management', 'newsletter/tool-registrations'],
]) {
  test(`${pkg}/${subpath} starts without Node built-ins`, () => checkBrowserEntry(pkg, subpath));
}

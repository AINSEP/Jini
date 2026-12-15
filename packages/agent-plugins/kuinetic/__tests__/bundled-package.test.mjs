import assert from 'node:assert/strict';
import test from 'node:test';
import { testBundledPackage } from '../../__tests__/test-bundled-skill-plugin.mjs';

const bundle = testBundledPackage({ url: import.meta.url, name: 'kuinetic', version: '0.2.0' });

test('declares enabled-plugin companions for design and motion', async () => {
  const { manifest } = await bundle();
  assert.deepEqual(manifest.extensions.jini.companions, ['ui-ux-design', 'motion']);
});

test('routes to the design fallback only when installed', async () => {
  const { router } = await bundle();
  assert.match(router, /Use `ui-ux-design` when installed for where motion belongs/);
});

test('ships the animation catalog in place of the old references and MCP manifest', async () => {
  const { names, router, payload } = await bundle();
  assert.deepEqual(names.sort(), ['kuinetic', 'kuinetic-animation']);
  assert.match(router, /references\/catalog\.md/);
  assert.deepEqual((await payload()).filter(file => file.includes('/references/') || file === 'mcp.json'),
    ['skills/kuinetic-animation/references/catalog.md']);
});

test('matches the latest changelog version', async () => {
  const { manifest, read } = await bundle();
  assert.equal(/^## (\S+)$/m.exec(await read('CHANGELOG.md'))?.[1], manifest.version);
});

test('keeps shipped text free of host names and tool names', async () => {
  const { manifest, read, payload } = await bundle();
  const { extensions, ...portable } = manifest;
  const host = /\b(?:Jini|Jenzi|Tovu|AINSEP)\b|load_agent_plugin|agent_plugin_|search_tools|describe_tool/i;
  assert.doesNotMatch(JSON.stringify(portable), host);
  for (const file of await payload()) {
    if (file !== 'plugin.json') assert.doesNotMatch(await read(file), host, file);
  }
});

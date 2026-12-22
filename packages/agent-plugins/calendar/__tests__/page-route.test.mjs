import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import express from 'express';
import { registerAgentPluginPageRoutes } from '@jini-ai/http-kit/agent-plugin-pages';
import { createAgentPluginLayout, createAgentPluginLifecycle } from '@jini-ai/agent-plugins/lifecycle';
import { forceRemove } from '../../dist/lifecycle/__tests__/fixtures/force-remove.js';
import { ports } from '../../dist/lifecycle/__tests__/test-support.js';
import { readAgentPluginAsset, readAgentPluginHtmlFragment } from '@jini-ai/agent-plugins/html-fragment';

test('serves the shipped Calendar declaration and assets only in the active authorized workspace', async t => {
  const root = await mkdtemp(join(tmpdir(), 'calendar-page-'));
  t.after(() => forceRemove(root));
  const layout = createAgentPluginLayout({ root });
  const lifecycle = createAgentPluginLifecycle({ ...ports, layout });
  const workspaceId = 'workspace';
  const pluginId = 'calendar';
  const sourceDir = fileURLToPath(new URL('../', import.meta.url));
  const packed = await lifecycle.packAgentPluginDirectory({ sourceDir });
  await lifecycle.installAgentPlugin({
    layout, workspaceId, archive: packed.bytes, expectedSha256: packed.sha256,
    archiveReader: lifecycle.createBundledSourceArchiveReader({}),
  });
  await lifecycle.recordBundledAgentPluginDigests({
    workspaceRoot: layout.forWorkspace({ workspaceId }).root,
    seeded: [{ pluginId, archiveDigest: packed.sha256 }],
  });
  await lifecycle.setAgentPluginEnabled({ workspaceId, pluginId, enabled: true, actor: 'owner' });
  const zoneRequests = [];
  let workspaceZone = "Pacific/Apia";
  const app = express();
  registerAgentPluginPageRoutes({ app, ports: {
    resolveWorkspace: async req => req.headers.authorization === 'owner' ? 'workspace' : undefined,
    findTrustedPluginPackages: lifecycle.findTrustedPluginPackages,
    resolveTimeZone: async input => { zoneRequests.push(input); return workspaceZone; },
    readFragment: readAgentPluginHtmlFragment,
    readAsset: readAgentPluginAsset,
  } });
  registerAgentPluginPageRoutes({ app, ports: {
    resolveWorkspace: async () => 'workspace',
    findTrustedPluginPackages: lifecycle.findTrustedPluginPackages,
    readFragment: readAgentPluginHtmlFragment,
    readAsset: readAgentPluginAsset,
  } }, { basePath: '/versioned', versionedAssets: true });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const page = '/api/agent-plugins/pages/calendar';
  const owner = { headers: { authorization: 'owner' } };
  const response = await fetch(origin + page, owner);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.value.timeZone, "Pacific/Apia");
  assert.match(body.value.html, /^<div data-jini-plugin="calendar">/);
  assert.ok(body.value.assets.includes(page + '/assets/ui/calendar.js'));
  const assets = await Promise.all(body.value.assets.map(url => fetch(origin + url, owner)));
  for (const asset of assets) {
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get('x-content-type-options'), 'nosniff');
    assert.ok((await asset.text()).length > 0);
  }
  const versionedPage = await (await fetch(origin + '/versioned/calendar')).json();
  const versioned = '/versioned/calendar/versions/' + packed.sha256 + '/assets/ui/calendar.js';
  assert.ok(versionedPage.value.assets.includes(versioned));
  const kept = await fetch(origin + versioned);
  assert.equal(kept.status, 200);
  assert.equal(kept.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  const otherRevision = await fetch(origin + versioned.replace(packed.sha256, '0'.repeat(64)));
  assert.equal(otherRevision.status, 404);
  assert.equal(otherRevision.headers.get('cache-control'), 'no-store');
  workspaceZone = undefined;
  const withoutZone = await fetch(origin + page, owner);
  assert.equal(withoutZone.status, 200);
  assert.deepEqual(await withoutZone.json(), { ok: true, value: { html: body.value.html, assets: body.value.assets } });
  const denied = await fetch(origin + page);
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error.code, 'PLUGIN_PAGE_FORBIDDEN');
  const unlisted = await fetch(origin + page + '/assets/plugin.json', owner);
  assert.equal(unlisted.status, 404);
  const error = await unlisted.json();
  assert.equal(error.error.code, 'PLUGIN_PAGE_NOT_FOUND');
  await lifecycle.setAgentPluginEnabled({ workspaceId, pluginId, enabled: false, actor: 'owner' });
  const disabled = await fetch(origin + body.value.assets[0], owner);
  assert.equal(disabled.status, 404);
  assert.deepEqual(await disabled.json(), error);
  assert.deepEqual(zoneRequests, [{ workspaceId, pluginId }, { workspaceId, pluginId }]);
});

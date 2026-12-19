import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import express from 'express';
import { registerAgentPluginPageRoutes } from '@jini-ai/http-kit/agent-plugin-pages';
import { readAgentPluginAsset, readAgentPluginHtmlFragment } from '@jini-ai/agent-plugins/html-fragment';

test('serves the shipped Calendar declaration and assets only in the active authorized workspace', async t => {
  let active = true;
  const app = express();
  registerAgentPluginPageRoutes({ app, ports: {
    resolveWorkspace: async req => req.headers.authorization === 'owner' ? 'workspace' : undefined,
    findTrustedPluginPackages: async query => {
      assert.deepEqual(query, { workspaceId: 'workspace', filename: 'plugin.json', contribution: 'plugin pages', requireActive: true });
      return active ? [{ trusted: {
        pluginId: 'jini/calendar',
        readPageText: ({ filename }) => readFile(new URL('../' + filename, import.meta.url), 'utf8'),
      } }] : [];
    },
    readFragment: readAgentPluginHtmlFragment,
    readAsset: readAgentPluginAsset,
  } });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const page = '/api/agent-plugins/pages/jini%2Fcalendar';
  const owner = { headers: { authorization: 'owner' } };
  const response = await fetch(origin + page, owner);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.match(body.value.html, /^<div data-jini-plugin="jini\/calendar">/);
  assert.ok(body.value.assets.includes(page + '/assets/ui/calendar.js'));
  const assets = await Promise.all(body.value.assets.map(url => fetch(origin + url, owner)));
  for (const asset of assets) {
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get('x-content-type-options'), 'nosniff');
    assert.ok((await asset.text()).length > 0);
  }
  const denied = await fetch(origin + page);
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).error.code, 'PLUGIN_PAGE_FORBIDDEN');
  const unlisted = await fetch(origin + page + '/assets/plugin.json', owner);
  assert.equal(unlisted.status, 404);
  const error = await unlisted.json();
  assert.equal(error.error.code, 'PLUGIN_PAGE_NOT_FOUND');
  active = false;
  const disabled = await fetch(origin + body.value.assets[0], owner);
  assert.equal(disabled.status, 404);
  assert.deepEqual(await disabled.json(), error);
});

import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createAgentPluginSiteLayout } from '../../lifecycle/layout.js';

const diagnostics = {
  rootOverride: ({ rootOverride }: { rootOverride: string }) => new Error(`Plugin root must be absolute: ${rootOverride}`),
  workspaceId: ({ workspaceId }: { workspaceId: string }) => new Error(`forWorkspace: '${workspaceId}' is not a valid workspace id`),
  pluginId: ({ pluginId }: { pluginId: string }) => new Error(`'${pluginId}' is not a valid Agent Plugin id`),
  pluginDataId: ({ pluginId }: { pluginId: string }) => new Error(`pluginDataDir: '${pluginId}' is not a valid Agent Plugin id`),
  memoryKind: () => new Error('Invalid plugin memory kind'),
};

test('workspace trees remain isolated and invalid IDs retain the exact diagnostics', () => {
  const layout = createAgentPluginSiteLayout({ siteDir: '/site', rootOverride: '/plugins', diagnostics });
  const a = layout.forWorkspace({ workspaceId: 'A' }); const b = layout.forWorkspace({ workspaceId: 'b' });
  assert.throws(() => createAgentPluginSiteLayout({ siteDir: '/site', rootOverride: 'relative', diagnostics }), { message: 'Plugin root must be absolute: relative' });
  assert.equal(layout.workspacesDir, '/plugins/ws');
  assert.equal(a.pluginDataDir({ pluginId: 'demo' }), '/plugins/ws/a/demo/data');
  assert.equal(b.pluginDataDir({ pluginId: 'demo' }), '/plugins/ws/b/demo/data');
  assert.throws(() => layout.forWorkspace({ workspaceId: 'Bad/ID' }), { message: "forWorkspace: 'Bad/ID' is not a valid workspace id" });
  assert.throws(() => a.pluginRootDir({ pluginId: '..' }), { message: "'..' is not a valid Agent Plugin id" });
  assert.throws(() => a.pluginRootDir({ pluginId: '../bad' }), { message: "'../bad' is not a valid Agent Plugin id" });
  assert.throws(() => a.pluginDataDir({ pluginId: 'BAD' }), { message: "pluginDataDir: 'BAD' is not a valid Agent Plugin id" });
});

test('learned memory and notes use separate plugin-owned directories and reject unknown kinds', () => {
  const { pluginMemoryDir } = createAgentPluginSiteLayout({ siteDir: '/site', rootOverride: '/plugins', diagnostics })
    .forWorkspace({ workspaceId: 'TENANT-B' });
  assert.equal(pluginMemoryDir({ pluginId: 'mailer', kind: 'learned' }), '/plugins/ws/tenant-b/mailer/memory/learned');
  assert.equal(pluginMemoryDir({ pluginId: 'mailer', kind: 'notes' }), '/plugins/ws/tenant-b/mailer/memory/notes');
  assert.throws(() => pluginMemoryDir({
    pluginId: 'mailer', kind: 'other' as Parameters<typeof pluginMemoryDir>[0]['kind'],
  }), { message: 'Invalid plugin memory kind' });
});

test('without an override the plugin root lives under the site directory, and package trees nest under the plugin root', () => {
  const layout = createAgentPluginSiteLayout({ siteDir: '/srv/site', rootOverride: undefined, diagnostics });
  assert.equal(layout.root, '/srv/site/agent-plugins');
  assert.equal(layout.workspacesDir, '/srv/site/agent-plugins/ws');
  const workspace = layout.forWorkspace({ workspaceId: 'workspace-local' });
  assert.equal(workspace.root, '/srv/site/agent-plugins/ws/workspace-local');
  assert.equal(workspace.pluginPackagesDir({ pluginId: 'mailer' }), '/srv/site/agent-plugins/ws/workspace-local/mailer/package/sha256');
  assert.throws(() => workspace.pluginPackagesDir({ pluginId: 'Mailer' }), { message: "'Mailer' is not a valid Agent Plugin id" });
});

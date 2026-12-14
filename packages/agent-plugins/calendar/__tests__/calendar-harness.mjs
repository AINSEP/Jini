import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAgentPluginLayout, createAgentPluginLifecycle } from '@jini-ai/agent-plugins/lifecycle';
import { forceRemove } from '../../dist/lifecycle/__tests__/fixtures/force-remove.js';
import { ports } from '../../dist/lifecycle/__tests__/test-support.js';
import { createCalendarStore } from '../lib/store.mjs';

export const zone = 'America/Los_Angeles';
export const range = { start: '2026-03-08T08:00:00Z', end: '2026-03-09T07:00:00Z', timeZone: zone };

export function workspace() {
  const nowMs = () => Date.parse('2026-03-09T03:00:00Z');
  return { store: createCalendarStore({ nowMs }), timeZone: zone, nowMs };
}

export async function installedCalendar(t) {
  const root = await mkdtemp(join(tmpdir(), 'calendar-'));
  t.after(() => forceRemove(root));
  const layout = createAgentPluginLayout({ root });
  const lifecycle = createAgentPluginLifecycle({ ...ports, layout });
  const workspaceId = 'calendar-test';
  const workspaceRoot = layout.forWorkspace({ workspaceId }).root;
  const { bytes, sha256 } = await lifecycle.packAgentPluginDirectory({
    sourceDir: fileURLToPath(new URL('../', import.meta.url)),
  });
  const installed = await lifecycle.installAgentPlugin({
    layout,
    workspaceId,
    archive: bytes,
    expectedSha256: sha256,
    archiveReader: lifecycle.createBundledSourceArchiveReader({}),
  });
  const pluginId = installed.pluginId;
  await lifecycle.recordBundledAgentPluginDigests({
    workspaceRoot,
    seeded: [{ pluginId, archiveDigest: installed.archiveDigest }],
  });
  await lifecycle.setAgentPluginActivation(
    { workspaceRoot, pluginId, enabled: true, actor: 'test' },
    { origin: 'bundled' }
  );
  return { lifecycle, workspaceId };
}

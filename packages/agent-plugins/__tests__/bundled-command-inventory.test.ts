import { readdir, readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { agentPluginPackages, isPublishedAgentPluginFile } from '../../../scripts/lib/agent-plugin-packages.js';

it('accounts for every shipped executable tool manifest in the bundled command conformance suites', async () => {
  const manifests: string[] = [];
  for (const plugin of agentPluginPackages) {
    const root = new URL(`../../../${plugin.sourceDir}/`, import.meta.url);
    const files = await readdir(root, { withFileTypes: true });
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith('.json') || !isPublishedAgentPluginFile({ path: file.name })) continue;
      const document = JSON.parse(await readFile(new URL(file.name, root), 'utf8')) as { tools?: unknown } | null;
      if (Array.isArray(document?.tools)) manifests.push(`${plugin.name}/${file.name}`);
    }
  }
  // google-workspace/__tests__/command-examples.test.mjs loads this manifest's real modules and
  // checks every projected registry descriptor. Changes to the inventory must add coverage there too.
  // Calendar's installed modules and projected examples are covered by calendar/__tests__/tools.test.mjs.
  expect(manifests.sort()).toEqual(['calendar/jini-agent-tools.json', 'google-workspace/jini-agent-tools.json']);
});

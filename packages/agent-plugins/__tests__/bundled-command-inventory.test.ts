import { readdir, readFile } from 'node:fs/promises';
import { parseAgentPluginToolsFile } from '../src/lifecycle/tools/index.js';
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
  // Office exercises its installed modules and workspace projection in office/__tests__/office.test.mjs.
  // Calendar's installed modules and projected examples are covered by calendar/__tests__/tools.test.mjs.
  // Scheduler runs every declared module against a recording scheduler in scheduler/__tests__.
  // Memory runs its operations in agent-memory/src/tools.test.ts.
  // The migrated bundles also load their real declarations in the tests below.
  expect(manifests.sort()).toEqual([
    'agent-memory/jini-agent-tools.json',
    'apply-to-jobs/jini-agent-tools.json',
    'calendar/jini-agent-tools.json',
    'google-workspace/jini-agent-tools.json',
    'notion/jini-agent-tools.json',
    'office/jini-agent-tools.json',
    'scheduler/jini-agent-tools.json',
    'search-visibility/jini-agent-tools.json',
    'security-guidance/jini-agent-tools.json',
    'weather/jini-agent-tools.json',
    'web-search/jini-agent-tools.json',
  ]);
});

const migratedPlugins = ['agent-memory', 'apply-to-jobs', 'notion', 'scheduler', 'search-visibility', 'security-guidance', 'weather', 'web-search'];

it.each(migratedPlugins)('loads the executable tool declarations for %s', async (plugin) => {
  const root = new URL(`../${plugin}/`, import.meta.url);
  const raw = await readFile(new URL('jini-agent-tools.json', root), 'utf8');
  const parsed = parseAgentPluginToolsFile({ raw });
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) throw new Error(`Invalid tool declaration for ${plugin}`);
  for (const descriptor of parsed.descriptors) {
    const { default: tool } = await import(new URL(descriptor.module, root).href);
    expect(typeof tool.invoke).toBe('function');
    if (descriptor.effect !== 'read') expect(typeof tool.describeAffectedResources).toBe('function');
  }
});

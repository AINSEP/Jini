import { expect, test } from 'vitest';
import { agentPluginSearchToolCatalog } from '../../host-tools/index.js';

/** Tool names a host might give: none of them belongs in Jini's own default text. */
const HOST_NAMES = /content_read|plugins_set_enabled|load_agent_plugin/;

function description(optional: Parameters<typeof agentPluginSearchToolCatalog>[1] = {}): string {
  const [tool] = agentPluginSearchToolCatalog({ permission: 'use' }, optional);
  return tool?.description ?? '';
}

test('the default search description names no host tool', () => {
  const text = description();
  expect(text).not.toMatch(HOST_NAMES);
  expect(text).toContain('Find an installed plugin by what you want to do, including plugins that are off.');
  expect(text).toContain('You know which plugin you need and want its full instructions.');
  expect(text.split('\n').find(line => line.startsWith('Arguments:'))).toBe('Arguments: Optional query, offset (default 0), and limit (1–50, default 10). Leave the query empty to list all installed plugins in plugin ID order. Use the returned nextOffset as offset to continue, keeping the query and limit unchanged.');
});

test('host tool names in the search description come from the host messages', () => {
  const text = description({ messages: { searchHostTools: {
    inventory: 'inventory_read.plugin', setEnabled: 'toggle_plugin', loadGuidance: 'read_guidance({ pluginId })',
  } } });
  expect(text).toContain('keeping the query and limit unchanged. For the full plugin inventory, use inventory_read.plugin.');
  expect(text).toContain('leaves them as they are. toggle_plugin changes enabled status. Offer to enable an off plugin. Maturity labels describe the plugin.');
  expect(text).toContain('You know which plugin you need and want its full instructions. Use read_guidance({ pluginId }) to open the guidance.');
});

test('each host tool name is optional; an absent one drops only its own sentence', () => {
  const text = description({ messages: { searchHostTools: { setEnabled: 'toggle_plugin' } } });
  expect(text).not.toContain('full plugin inventory');
  expect(text).toContain('toggle_plugin changes enabled status.');
  expect(text).toContain('You know which plugin you need and want its full instructions.');
});

test('search guidance excludes Soon plugins from enable offers', () => {
  for (const text of [description(), description({ messages: { searchHostTools: { setEnabled: 'toggle_plugin' } } })]) {
    expect(text).toContain('Never offer to enable a plugin marked Soon');
  }
});

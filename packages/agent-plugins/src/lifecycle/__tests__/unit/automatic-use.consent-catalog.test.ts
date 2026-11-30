import { expect, it } from 'vitest';
import { createAutomaticAgentPluginUse, type AutomaticAgentPluginPorts,
  type ChatAgentPluginState } from '../../automatic-use.js';
import type { AgentPluginSearchCandidate } from '../../search.js';

function fixture({ state, skip = false }: { state: ChatAgentPluginState; skip?: boolean }, _optional = {}) {
  const candidates: AgentPluginSearchCandidate[] = ['selected', 'unselected'].map(pluginId => ({
    pluginId, enabled: true, keywords: ['authoring'], provides: ['authoring'], skills: [], mcpServerIds: [],
  }));
  const resolved: string[] = [];
  const asked: string[][] = [];
  const ports: AutomaticAgentPluginPorts = {
    list: async () => candidates,
    rank: ({ candidates: available }) => available.filter(plugin => plugin.pluginId === 'selected')
      .map(plugin => ({ ...plugin, score: 4 })),
    resolve: async ({ pluginId }) => {
      resolved.push(pluginId);
      // Keep admitted guidance unreadable so its catalog pointer remains observable.
      return { ok: false, reason: 'Instructions are unavailable' };
    },
    ask: async ({ matches }) => {
      asked.push(matches.map(match => match.id));
      return { action: skip ? 'skip' : 'use', selected: skip ? [] : ['selected'] };
    },
    saveAuto: async () => {},
    publish: async () => {},
    formatPluginToolPointer: ({ pluginId }) => `read_plugin(${pluginId})`,
  };
  return { controller: createAutomaticAgentPluginUse({ mode: 'ask', state, ports }), resolved, asked };
}

it('a saved empty Ask selection advertises no installed plugins and refuses an explicit load', async () => {
  const f = fixture({ state: { decision: { selected: [], asked: true }, excluded: [] } });
  expect(await f.controller.prepare({ query: 'authoring' })).toBe('');
  expect(await f.controller.prepare({ capabilities: ['authoring'] })).toBe('');
  expect(await f.controller.load({ pluginId: 'unselected' })).toEqual({ status: 'excluded', guidance: '' });
  expect(f.resolved).toEqual([]);
  expect(f.asked).toEqual([]);
});

it('saved Ask consent advertises only admitted unreadable guidance, excluding unselected installed plugins', async () => {
  const f = fixture({ state: { decision: { selected: ['selected'], asked: true }, excluded: [] } });
  const note = await f.controller.prepare({ query: 'authoring' });
  expect(note).toContain('Load: read_plugin(selected)');
  expect(note).not.toContain('unselected');
  expect(await f.controller.load({ pluginId: 'unselected' })).toEqual({ status: 'excluded', guidance: '' });
  expect(f.resolved).toEqual(['selected']);
  expect(f.asked).toEqual([]);
});

it('a fresh Skip decision removes pointers for both offered and unrelated installed plugins', async () => {
  const f = fixture({ state: { decision: null, excluded: [] }, skip: true });
  expect(await f.controller.prepare({ query: 'authoring' })).toBe('');
  expect(await f.controller.prepare({ capabilities: ['authoring'] })).toBe('');
  expect(f.asked).toEqual([['selected']]);
  expect(f.resolved).toEqual([]);
});

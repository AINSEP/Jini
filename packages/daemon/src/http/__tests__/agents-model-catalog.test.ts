import { describe, expect, it } from 'vitest';
import { agentListRoute, agentRescanRoute, type AgentSummary } from '../agents.js';
const agents: readonly AgentSummary[] = [{ id: 'gemini', name: 'Retired' }, {
  id: 'antigravity', name: 'Antigravity', models: [{ id: 'google-new', label: 'Google New', identityKind: 'concrete' }],
  modelCatalog: { models: [{ id: 'google-new', label: 'Google New', identityKind: 'concrete' }], source: 'cli', freshness: 'fresh', fetchedAt: '2026-10-06T00:00:00.000Z', expiresAt: '2026-10-06T00:15:00.000Z', coverage: 'account', launchFingerprint: 'scope', diagnostics: [] },
  defaultModelResolution: { status: 'resolved', id: 'google-new', source: 'config-file', resolvedAt: '2026-10-06T00:00:00.000Z', launchFingerprint: 'scope' },
}];
describe('/api/agents model catalogs', () => {
  it('preserves catalog provenance/default resolution and filters retired entries on list and rescan', async () => {
    const deps = { listAgents: () => agents, rescanAgents: () => agents };
    for (const route of [agentListRoute, agentRescanRoute]) {
      const result = await route.handle({ input: undefined, deps });
      expect(result).toEqual({ ok: true, value: { agents: [agents[1]] } });
      expect(JSON.stringify(result)).not.toContain('gemini');
    }
  });

  it('sends a retired entry that carries a reason on list and rescan', async () => {
    const retired: AgentSummary = { id: 'gemini', name: 'Retired', available: false, retiredReason: 'Replaced by Antigravity' };
    const deps = { listAgents: () => [retired] };
    for (const route of [agentListRoute, agentRescanRoute]) {
      expect(await route.handle({ input: undefined, deps })).toEqual({ ok: true, value: { agents: [retired] } });
    }
  });
});

it('retains a host-supported retired id across discovery and refresh', async () => {
  const custom = [{ id: 'gemini', name: 'Custom', includeRetiredAgent: true }];
  for (const route of [agentListRoute, agentRescanRoute]) {
    expect(await route.handle({ input: undefined, deps: { listAgents: () => custom } })).toEqual({ ok: true, value: { agents: custom } });
  }
});

it('preserves OpenCode pricing and the resolved free model for agent summaries', async () => {
  const agent: AgentSummary = { id: 'opencode', name: 'OpenCode',
    models: [{ id: 'opencode/big-pickle', label: 'Big Pickle', pricing: 'free' }],
    defaultModelResolution: { status: 'resolved', id: 'opencode/big-pickle', source: 'cli',
      resolvedAt: '2026-01-01T00:00:00.000Z', launchFingerprint: 'fixture' } };
  const result = await agentListRoute.handle({ input: undefined, deps: { listAgents: () => [agent] } });
  expect(result).toEqual({ ok: true, value: { agents: [agent] } });
});

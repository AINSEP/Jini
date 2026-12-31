import { expect, it } from 'vitest';
import { DEFAULT_MODEL_OPTION, validateRuntimeSelection } from '../../models.js';
import { normalizeDiscoveredModels } from '../../core/model-discovery-shared.js';
import { discoveryContext, offlineDiscoveryDeps } from './discovery-fakes.js';
import { claudeAgentDef } from '../claude/index.js';
import { codexAgentDef } from '../codex/index.js';
import { aiderAgentDef } from '../aider/index.js';
import { antigravityAgentDef } from '../antigravity/index.js';
import { codebuddyAgentDef } from '../codebuddy/index.js';
import { cursorAgentDef } from '../cursor-agent/index.js';
import { hermesAgentDef } from '../hermes/index.js';
import { opencodeAgentDef } from '../opencode/index.js';
import { piAgentDef } from '../pi/index.js';
const definitions = [claudeAgentDef, codexAgentDef, aiderAgentDef, antigravityAgentDef, codebuddyAgentDef, cursorAgentDef, hermesAgentDef, opencodeAgentDef, piAgentDef];

it.each(definitions)('offers only the CLI default before discovery for $id', async def => {
  expect(def.fallbackModels).toEqual([DEFAULT_MODEL_OPTION]);
  const result = await def.discoverModels({ context: discoveryContext }, { deps: offlineDiscoveryDeps() });
  expect(result.models).toEqual([]);
});
it.each(definitions)('accepts a saved id for $id while offline', def => {
  const agent = { id: def.id, available: true, authStatus: 'ok' as const, modelsSource: 'fallback' as const,
    supportsCustomModel: !('supportsCustomModel' in def) || def.supportsCustomModel,
    keepsSavedModel: 'keepsSavedModel' in def && def.keepsSavedModel, models: [] };
  expect(validateRuntimeSelection({ agents: [agent], agentId: def.id, modelId: 'saved-id' })).toBeNull();
});

it.each(definitions)('keeps the last good catalog when a refresh fails for $id', async def => {
  const deps = offlineDiscoveryDeps();
  const cold = await def.discoverModels({ context: discoveryContext }, { deps });
  // Fill the scoped cache as a successful probe would, then refresh with every probe offline.
  const entry = [...deps.cache.values()][0]!;
  entry.good = { ...cold, freshness: 'fresh', models: normalizeDiscoveredModels({ models: [
    { id: 'seen-first', label: 'Seen first' }, { id: 'seen-second', label: 'Seen second' },
  ] }) };
  delete entry.failed;
  delete entry.retryAt;
  const stale = await def.discoverModels({ context: discoveryContext }, { deps, force: true });
  expect(stale.freshness).toBe('stale');
  expect(stale.models.map(row => row.id)).toEqual(['seen-first', 'seen-second']);
});
